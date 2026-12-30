/** Smart Feed v2 («Умная лента») — executive triage across all mailboxes (TASK-125). */
import { invoke } from "@tauri-apps/api/core";
import { isAutomatedSender, isMarketingNoise } from "./search-helpers.ts";
import {
  buildDeadlineDays,
  buildQuickReplies,
  classifyFinanceOrRisk,
  clusterNoiseStacks,
  computeWaitingItems,
  extractAmount,
  extractCommitment,
  extractEmailAddress,
  extractSenderName,
  formatWaitAge,
  isMutedSender,
  parseAnyDueIso,
  toLocalIsoDate,
  urgencyGroupOf,
  type SentLike,
  type UrgencyGroup,
} from "./smart-feed-helpers.ts";

export interface SmartFeedAnalysis {
  summary: string;
  category: string;
  importance: string;
  dates: string[];
  tasks: string[];
  actions: string[];
  due_date?: string;
}

export interface SmartFeedItem {
  folder: string;
  uid: number;
  from: string;
  subject: string;
  date: string;
  seen: boolean;
  flagged: boolean;
  has_attachments: boolean;
  thread_key: string;
  analysis: SmartFeedAnalysis | null;
}

interface SenderHistoryDto {
  total: number;
  items: Array<{
    folder: string;
    uid: number;
    from: string;
    subject: string;
    date: string;
  }>;
}

export interface SmartFeedCallbacks {
  onOpenInMail: (item: SmartFeedItem) => void;
  onReply: (item: SmartFeedItem, draft?: string) => void;
  onAddCalendar: (item: SmartFeedItem, label: string) => void;
  onToast: (msg: string) => void;
  onRefreshBadge?: (replyCount: number) => void;
  shortTime: (raw: string) => string;
  accountLabel: (folderKey: string) => string;
}

type FeedTab = "reply" | "waiting" | "finance" | "dates" | "tasks" | "noise";
type FeedViewMode = "cards" | "compact" | "focus";

const SNOOZE_KEY = "soroka.feedSnoozed.v1";
const DONE_KEY = "soroka.feedDone.v1";
const DONE_TASKS_KEY = "soroka.feedTasksDone.v1";
const MUTED_KEY = "soroka.feedMutedSenders.v1";
const MODE_KEY = "soroka.feedViewMode.v1";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* ignore storage errors */
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function itemKey(it: { folder: string; uid: number }): string {
  return `${it.folder}::${it.uid}`;
}

function tomorrowIsoAndTs(): { iso: string; ts: number } {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  return { iso: toLocalIsoDate(d), ts: d.getTime() };
}

const GROUP_TITLES: Record<UrgencyGroup, string> = {
  hot: "Горит / просрочено",
  finance: "Деньги и риски",
  waiting_long: "Ждёт больше 2 дней",
  today: "Сегодня",
  other: "Остальное",
};

interface UndoAction {
  label: string;
  run: () => Promise<void> | void;
}

export class SmartFeedController {
  private root: HTMLElement;
  private cb: SmartFeedCallbacks;
  private items: SmartFeedItem[] = [];
  private sentItems: SentLike[] = [];
  private tab: FeedTab = "reply";
  private mode: FeedViewMode = "cards";
  private selectedKey = "";
  private selectedDayIso = "";
  private snoozed: Record<string, number> = {};
  private doneLocal: Record<string, number> = {};
  private doneTasks: Record<string, boolean> = {};
  private mutedSenders: string[] = [];
  private expandedStacks = new Set<string>();
  private previewCache = new Map<string, string>();
  private radarCache = new Map<string, SenderHistoryDto>();
  private previewLoading = false;
  private activeDraftText = "";
  private activeDraftKey = "";
  private loading = false;
  private analyzing = false;
  private analyzeCancel = false;
  private analyzeProgress = "";
  private undoAction: UndoAction | null = null;
  private undoTimer: number | null = null;
  private onKeyBound: (e: KeyboardEvent) => void;

  constructor(root: HTMLElement, cb: SmartFeedCallbacks) {
    this.root = root;
    this.cb = cb;
    this.snoozed = loadJson<Record<string, number>>(SNOOZE_KEY, {});
    this.doneLocal = loadJson<Record<string, number>>(DONE_KEY, {});
    this.doneTasks = loadJson<Record<string, boolean>>(DONE_TASKS_KEY, {});
    this.mutedSenders = loadJson<string[]>(MUTED_KEY, []);
    const savedMode = loadJson<string>(MODE_KEY, "cards");
    this.mode = savedMode === "compact" || savedMode === "focus" ? savedMode : "cards";
    this.onKeyBound = (e) => this.handleKeydown(e);
    this.mountShell();
    document.addEventListener("keydown", this.onKeyBound);
  }

  public dispose(): void {
    document.removeEventListener("keydown", this.onKeyBound);
    if (this.undoTimer !== null) window.clearTimeout(this.undoTimer);
  }

  private isVisible(): boolean {
    return !this.root.classList.contains("hidden");
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="sf-head">
        <div class="sf-head-left">
          <h1>Умная лента</h1>
          <div class="sf-mode-switch" role="group" aria-label="Режим отображения">
            <button type="button" class="sf-mode-btn" data-sf-mode="cards">Карточки</button>
            <button type="button" class="sf-mode-btn" data-sf-mode="compact">Компактно</button>
            <button type="button" class="sf-mode-btn" data-sf-mode="focus">Фокус</button>
          </div>
        </div>
        <div class="sf-head-right">
          <div id="sf-progress" class="sf-progress"></div>
          <button type="button" id="sf-analyze-all" class="sf-btn hidden"></button>
          <button type="button" id="sf-unmute" class="sf-btn sf-ghost hidden" title="Показать скрытых отправителей"></button>
          <button type="button" id="sf-refresh" class="sf-btn">Обновить</button>
        </div>
      </div>
      <div id="sf-briefing" class="sf-briefing hidden"></div>
      <div id="sf-tiles" class="sf-tiles hidden"></div>
      <div id="sf-tabs" class="sf-tabs" role="tablist"></div>
      <div id="sf-timeline" class="sf-timeline hidden"></div>
      <div class="sf-body">
        <div id="sf-list" class="sf-list"></div>
        <aside id="sf-preview" class="sf-preview hidden"></aside>
      </div>
      <div class="sf-foot">
        <span>J / K — навигация · R — ответить · E — готово · S — завтра · Enter — в почту · Ctrl+Z — отмена</span>
        <span id="sf-unanalyzed" class="sf-unanalyzed hidden"></span>
      </div>
      <div id="sf-undo" class="sf-undo hidden">
        <span id="sf-undo-text"></span>
        <button type="button" id="sf-undo-btn">Отменить (Ctrl+Z)</button>
      </div>
    `;

    this.root.querySelector("#sf-refresh")?.addEventListener("click", () => {
      void this.load();
    });
    this.root.querySelector("#sf-analyze-all")?.addEventListener("click", () => {
      if (this.analyzing) {
        this.analyzeCancel = true;
      } else {
        void this.analyzeMissingBatch();
      }
    });
    this.root.querySelector("#sf-unmute")?.addEventListener("click", () => {
      this.mutedSenders = [];
      saveJson(MUTED_KEY, this.mutedSenders);
      this.cb.onToast("Список скрытых отправителей очищен");
      this.render();
    });
    this.root.querySelector("#sf-undo-btn")?.addEventListener("click", () => {
      void this.triggerUndo();
    });
    this.root.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const modeBtn = target.closest<HTMLButtonElement>("[data-sf-mode]");
      if (modeBtn) {
        const m = modeBtn.dataset.sfMode as FeedViewMode;
        if (m === "cards" || m === "compact" || m === "focus") {
          this.mode = m;
          saveJson(MODE_KEY, m);
          if (m !== "compact" && this.tab !== "dates") this.selectedDayIso = "";
          this.render();
        }
        return;
      }
      const tabBtn = target.closest<HTMLButtonElement>("[data-sf-tab]");
      if (tabBtn) {
        this.tab = (tabBtn.dataset.sfTab as FeedTab) || "reply";
        this.activeDraftText = "";
        this.activeDraftKey = "";
        if (this.tab !== "dates" && this.mode !== "compact") this.selectedDayIso = "";
        this.render();
        return;
      }
      const dayBtn = target.closest<HTMLButtonElement>("[data-sf-day]");
      if (dayBtn) {
        const iso = dayBtn.dataset.sfDay || "";
        this.selectedDayIso = this.selectedDayIso === iso ? "" : iso;
        this.render();
        return;
      }
      const stkToggle = target.closest<HTMLButtonElement>("[data-sf-stk-toggle]");
      if (stkToggle) {
        e.stopPropagation();
        const sid = stkToggle.dataset.sfStkToggle || "";
        if (this.expandedStacks.has(sid)) this.expandedStacks.delete(sid);
        else this.expandedStacks.add(sid);
        this.render();
        return;
      }
      const stkRead = target.closest<HTMLButtonElement>("[data-sf-stk-read]");
      if (stkRead) {
        e.stopPropagation();
        const sid = stkRead.dataset.sfStkRead || "";
        void this.markStackRead(sid);
        return;
      }
      const actBtn = target.closest<HTMLButtonElement>("[data-sf-act]");
      if (actBtn) {
        e.stopPropagation();
        void this.handleAction(actBtn.dataset.sfAct ?? "", actBtn.dataset.sfKey ?? "");
        return;
      }
      const taskCb = target.closest<HTMLInputElement>("[data-sf-task]");
      if (taskCb) {
        const tk = taskCb.dataset.sfTask ?? "";
        this.doneTasks[tk] = taskCb.checked;
        saveJson(DONE_TASKS_KEY, this.doneTasks);
        this.render();
        return;
      }
      const taskOpen = target.closest<HTMLElement>("[data-sf-task-open]");
      if (taskOpen) {
        const key = taskOpen.dataset.sfTaskOpen ?? "";
        const it = this.items.find((x) => itemKey(x) === key);
        if (it) {
          this.selectedKey = key;
          void this.ensurePreviewAndRadar(it);
          this.renderPreview();
        }
        return;
      }
      const card = target.closest<HTMLElement>("[data-sf-key]");
      if (card) {
        const key = card.dataset.sfKey ?? "";
        this.selectedKey = key;
        this.activeDraftText = "";
        this.activeDraftKey = "";
        const found = this.findItemOrWaiting(key);
        if (found) void this.ensurePreviewAndRadar(found);
        this.render();
      }
    });
  }

  public async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const digest = this.root.querySelector("#sf-briefing");
    if (digest && this.items.length === 0) {
      digest.classList.remove("hidden");
      digest.textContent = "Загружаю письма со всех ящиков…";
    }
    try {
      const [rows, sent] = await Promise.all([
        invoke<SmartFeedItem[]>("get_smart_feed_items"),
        invoke<SentLike[]>("get_smart_feed_sent").catch(() => [] as SentLike[]),
      ]);
      this.items = Array.isArray(rows) ? rows : [];
      this.sentItems = Array.isArray(sent) ? sent : [];
      const now = Date.now();
      let dirty = false;
      for (const [k, until] of Object.entries(this.snoozed)) {
        if (until <= now) {
          delete this.snoozed[k];
          dirty = true;
        }
      }
      if (dirty) saveJson(SNOOZE_KEY, this.snoozed);
    } catch (err) {
      this.cb.onToast(`Умная лента: не удалось загрузить данные (${String(err)})`);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private waitingAsItems(): SmartFeedItem[] {
    const waitingSent = computeWaitingItems(this.sentItems, this.items, Date.now(), 48);
    return waitingSent.map((s) => ({
      folder: s.folder,
      uid: s.uid,
      from: s.to,
      subject: s.subject,
      date: s.date,
      seen: true,
      flagged: false,
      has_attachments: false,
      thread_key: s.thread_key,
      analysis: {
        summary: "Вы отправили письмо более 2 дней назад — ответа в цепочке пока нет.",
        category: "жду ответа",
        importance: "обычная",
        dates: [],
        tasks: [],
        actions: [],
      },
    }));
  }

  private findItemOrWaiting(key: string): SmartFeedItem | undefined {
    return this.items.find((x) => itemKey(x) === key) || this.waitingAsItems().find((x) => itemKey(x) === key);
  }

  private buckets() {
    const now = Date.now();
    const isHiddenLocal = (it: { folder: string; uid: number }) => {
      const k = itemKey(it);
      return (this.snoozed[k] ?? 0) > now || Boolean(this.doneLocal[k]);
    };

    const reply: SmartFeedItem[] = [];
    const finance: SmartFeedItem[] = [];
    const dates: SmartFeedItem[] = [];
    const noise: SmartFeedItem[] = [];
    const tasks: Array<{ key: string; text: string; item: SmartFeedItem; done: boolean }> = [];
    let unanalyzed = 0;

    for (const it of this.items) {
      if (isHiddenLocal(it)) continue;
      if (!it.analysis) unanalyzed += 1;

      const a = it.analysis;
      const fin = classifyFinanceOrRisk(it.subject, a?.summary ?? "", a?.category ?? "");
      const isNoise = isMarketingNoise(it.subject, it.from, a?.category ?? "", a?.summary ?? "");
      const isAuto = isAutomatedSender(it.from);

      if (fin.match && !isNoise) {
        finance.push(it);
      }

      if (a) {
        if ((a.dates && a.dates.length > 0) || Boolean(a.due_date)) {
          dates.push(it);
        }
        const commit = extractCommitment(a.tasks ?? [], a.summary ?? "");
        if (a.tasks && a.tasks.length > 0) {
          a.tasks.forEach((t, idx) => {
            const text = t.trim();
            if (!text) return;
            const key = `${itemKey(it)}#${idx}`;
            tasks.push({ key, text, item: it, done: Boolean(this.doneTasks[key]) });
          });
        } else if (commit && !isNoise) {
          const key = `${itemKey(it)}#c`;
          tasks.push({ key, text: commit, item: it, done: Boolean(this.doneTasks[key]) });
        }
      }

      if (isNoise && !it.seen) {
        noise.push(it);
        continue;
      }

      if (isMutedSender(it.from, this.mutedSenders)) {
        continue;
      }

      const needsReply =
        !it.seen &&
        (it.flagged ||
          a?.importance === "высокая" ||
          (a?.tasks && a.tasks.length > 0) ||
          (!isAuto && !isNoise));
      if (needsReply) reply.push(it);
    }

    const waiting = this.waitingAsItems().filter((it) => !isHiddenLocal(it));

    // Sort reply by urgency & age descending
    const nowDate = new Date();
    reply.sort((a, b) => {
      const dueA = parseAnyDueIso(a.analysis?.due_date || a.analysis?.dates?.[0] || "", nowDate);
      const dueB = parseAnyDueIso(b.analysis?.due_date || b.analysis?.dates?.[0] || "", nowDate);
      const ageA = formatWaitAge(a.date, now).hours;
      const ageB = formatWaitAge(b.date, now).hours;
      const pri = (x: SmartFeedItem, due: string, age: number) => {
        const g = urgencyGroupOf({
          dueIso: due,
          ageHours: age,
          isFinance: classifyFinanceOrRisk(x.subject, x.analysis?.summary ?? "", x.analysis?.category ?? "").match,
          importance: x.analysis?.importance,
          now: nowDate,
        });
        return g === "hot" ? 0 : g === "finance" ? 1 : g === "waiting_long" ? 2 : g === "today" ? 3 : 4;
      };
      return pri(a, dueA, ageA) - pri(b, dueB, ageB) || ageB - ageA;
    });

    return { reply, waiting, finance, dates, tasks, noise, unanalyzed };
  }

  private currentVisibleList(): SmartFeedItem[] {
    const b = this.buckets();
    let list: SmartFeedItem[] =
      this.tab === "reply"
        ? b.reply
        : this.tab === "waiting"
        ? b.waiting
        : this.tab === "finance"
        ? b.finance
        : this.tab === "dates"
        ? b.dates
        : this.tab === "noise"
        ? b.noise
        : [];
    if (this.selectedDayIso) {
      const nowDate = new Date();
      list = list.filter((it) => {
        const due = parseAnyDueIso(it.analysis?.due_date || it.analysis?.dates?.[0] || "", nowDate);
        return due === this.selectedDayIso;
      });
    }
    return list;
  }

  private showUndo(label: string, run: () => Promise<void> | void): void {
    this.undoAction = { label, run };
    const box = this.root.querySelector<HTMLElement>("#sf-undo");
    const txt = this.root.querySelector<HTMLElement>("#sf-undo-text");
    if (box && txt) {
      txt.textContent = label;
      box.classList.remove("hidden");
    }
    if (this.undoTimer !== null) window.clearTimeout(this.undoTimer);
    this.undoTimer = window.setTimeout(() => {
      this.undoAction = null;
      box?.classList.add("hidden");
    }, 6000);
  }

  private async triggerUndo(): Promise<void> {
    const act = this.undoAction;
    if (!act) return;
    this.undoAction = null;
    if (this.undoTimer !== null) window.clearTimeout(this.undoTimer);
    this.root.querySelector("#sf-undo")?.classList.add("hidden");
    await act.run();
    this.render();
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.isVisible()) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && this.undoAction) {
      e.preventDefault();
      e.stopPropagation();
      void this.triggerUndo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const list = this.currentVisibleList();
    if (list.length === 0) return;
    const curIdx = Math.max(0, list.findIndex((x) => itemKey(x) === this.selectedKey));
    const cur = list[curIdx];
    const k = e.key.toLowerCase();
    if (k === "j") {
      e.preventDefault();
      const next = list[Math.min(list.length - 1, curIdx + 1)];
      this.selectedKey = itemKey(next);
      this.activeDraftText = "";
      void this.ensurePreviewAndRadar(next);
      this.render();
    } else if (k === "k") {
      e.preventDefault();
      const prev = list[Math.max(0, curIdx - 1)];
      this.selectedKey = itemKey(prev);
      this.activeDraftText = "";
      void this.ensurePreviewAndRadar(prev);
      this.render();
    } else if (k === "e") {
      e.preventDefault();
      void this.handleAction("done", itemKey(cur));
    } else if (k === "s") {
      e.preventDefault();
      void this.handleAction("snz-tomorrow", itemKey(cur));
    } else if (k === "r") {
      e.preventDefault();
      this.cb.onReply(cur, this.activeDraftText || undefined);
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.cb.onOpenInMail(cur);
    }
  }

  private async markStackRead(stackId: string): Promise<void> {
    const stacks = clusterNoiseStacks(this.buckets().noise);
    const stk = stacks.find((s) => s.id === stackId);
    if (!stk) return;
    const touched = stk.items.slice();
    for (const it of touched) {
      this.doneLocal[itemKey(it)] = Date.now();
      it.seen = true;
      void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: true }).catch(() => undefined);
    }
    saveJson(DONE_KEY, this.doneLocal);
    this.showUndo(`Прочитано писем: ${touched.length}`, () => {
      for (const it of touched) {
        delete this.doneLocal[itemKey(it)];
        it.seen = false;
        void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: false }).catch(() => undefined);
      }
      saveJson(DONE_KEY, this.doneLocal);
    });
    this.render();
  }

  private async handleAction(act: string, key: string): Promise<void> {
    if (act === "noise-all") {
      const noiseItems = this.buckets().noise;
      for (const it of noiseItems) {
        this.doneLocal[itemKey(it)] = Date.now();
        it.seen = true;
        void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: true }).catch(() => undefined);
      }
      saveJson(DONE_KEY, this.doneLocal);
      this.showUndo(`Отмечено прочитанными: ${noiseItems.length}`, () => {
        for (const it of noiseItems) {
          delete this.doneLocal[itemKey(it)];
          it.seen = false;
          void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: false }).catch(() => undefined);
        }
        saveJson(DONE_KEY, this.doneLocal);
      });
      this.render();
      return;
    }

    const item = this.findItemOrWaiting(key);
    if (!item) return;

    if (act === "open") {
      this.cb.onOpenInMail(item);
    } else if (act === "reply") {
      this.cb.onReply(item, this.activeDraftKey === key && this.activeDraftText ? this.activeDraftText : undefined);
    } else if (act === "cal") {
      const label = item.analysis?.due_date || item.analysis?.dates?.[0] || "";
      this.cb.onAddCalendar(item, label);
    } else if (act === "done") {
      const wasSeen = item.seen;
      const isWaiting = this.tab === "waiting";
      this.doneLocal[key] = Date.now();
      saveJson(DONE_KEY, this.doneLocal);
      if (!isWaiting) {
        item.seen = true;
        try {
          await invoke("set_seen", { folder: item.folder, uid: item.uid, seen: true });
        } catch (err) {
          this.cb.onToast(`Не удалось пометить прочитанным: ${String(err)}`);
        }
      }
      if (this.selectedKey === key) this.selectedKey = "";
      this.showUndo(`Готово: «${item.subject.slice(0, 42)}»`, async () => {
        delete this.doneLocal[key];
        saveJson(DONE_KEY, this.doneLocal);
        if (!isWaiting && !wasSeen) {
          item.seen = false;
          await invoke("set_seen", { folder: item.folder, uid: item.uid, seen: false }).catch(() => undefined);
        }
      });
      this.render();
    } else if (act === "mute") {
      const addr = extractEmailAddress(item.from) || item.from.trim().toLowerCase();
      if (!this.mutedSenders.includes(addr)) {
        this.mutedSenders.push(addr);
        saveJson(MUTED_KEY, this.mutedSenders);
      }
      if (this.selectedKey === key) this.selectedKey = "";
      this.showUndo(`Скрыт из «Требует ответа»: ${extractSenderName(item.from)}`, () => {
        this.mutedSenders = this.mutedSenders.filter((m) => m !== addr);
        saveJson(MUTED_KEY, this.mutedSenders);
      });
      this.render();
    } else if (act === "snz-tomorrow") {
      const { iso, ts } = tomorrowIsoAndTs();
      this.snoozed[key] = ts;
      saveJson(SNOOZE_KEY, this.snoozed);
      // Best-effort reminder in calendar_events
      void invoke("add_calendar_event", {
        title: `Вернуться к письму: ${item.subject}`,
        start: iso,
        end: null,
        time: "09:00",
        description: `От: ${item.from}`,
        folder: item.folder,
        uid: item.uid,
      }).catch(() => undefined);
      if (this.selectedKey === key) this.selectedKey = "";
      this.showUndo("Отложено до завтра 09:00 (добавлено в календарь)", () => {
        delete this.snoozed[key];
        saveJson(SNOOZE_KEY, this.snoozed);
      });
      this.render();
    }
  }

  private async analyzeMissingBatch(): Promise<void> {
    const queue = this.items.filter((it) => !it.analysis && !this.doneLocal[itemKey(it)]).slice(0, 15);
    if (queue.length === 0) {
      this.cb.onToast("Все загруженные письма уже разобраны ИИ");
      return;
    }
    this.analyzing = true;
    this.analyzeCancel = false;
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < queue.length; i += 1) {
      if (this.analyzeCancel) break;
      const it = queue[i];
      this.analyzeProgress = `Стоп (${i + 1}/${queue.length})`;
      this.renderHeaderControls(this.buckets().unanalyzed);
      try {
        const res = await invoke<SmartFeedAnalysis>("analyze_message", {
          folder: it.folder,
          uid: it.uid,
          subject: it.subject,
          from: it.from,
        });
        it.analysis = res;
        ok += 1;
        this.render();
      } catch {
        fail += 1;
      }
    }
    this.analyzing = false;
    this.analyzeProgress = "";
    this.cb.onToast(fail > 0 ? `Разобрано: ${ok}, ошибок: ${fail}` : `Разобрано писем ИИ: ${ok}`);
    this.render();
  }

  private async ensurePreviewAndRadar(item: SmartFeedItem): Promise<void> {
    const k = itemKey(item);
    const jobs: Promise<void>[] = [];
    if (!this.previewCache.has(k)) {
      this.previewLoading = true;
      this.renderPreview();
      jobs.push(
        invoke<{ text?: string | null; html?: string | null }>("get_message_body", {
          folder: item.folder,
          uid: item.uid,
        })
          .then((res) => {
            const raw = (res.text || "").trim() || (res.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
            const clean = raw.replace(/<\/?(div|br|p|span)[^>]*>/gi, " ").replace(/\s+/g, " ").trim();
            this.previewCache.set(k, clean.slice(0, 2200) || "(Текст письма пуст)");
          })
          .catch((err) => {
            this.previewCache.set(k, `Не удалось загрузить текст письма: ${String(err)}`);
          })
          .finally(() => {
            this.previewLoading = false;
          }),
      );
    }
    const email = extractEmailAddress(item.from);
    if (email && !this.radarCache.has(email)) {
      jobs.push(
        invoke<SenderHistoryDto>("get_sender_history", {
          email,
          excludeFolder: item.folder,
          excludeUid: item.uid,
        })
          .then((hist) => {
            this.radarCache.set(email, hist);
          })
          .catch(() => {
            // Fallback to in-memory items across all mailboxes
            const peers = this.items.filter((x) => itemKey(x) !== k && extractEmailAddress(x.from) === email);
            this.radarCache.set(email, {
              total: peers.length + 1,
              items: peers.slice(0, 4).map((x) => ({
                folder: x.folder,
                uid: x.uid,
                from: x.from,
                subject: x.subject,
                date: x.date,
              })),
            });
          }),
      );
    }
    if (jobs.length > 0) {
      await Promise.all(jobs);
      if (this.selectedKey === k) this.renderPreview();
    }
  }

  private renderHeaderControls(unanalyzed: number): void {
    this.root.querySelectorAll<HTMLButtonElement>("[data-sf-mode]").forEach((btn) => {
      btn.classList.toggle("on", btn.dataset.sfMode === this.mode);
    });
    const analyzeBtn = this.root.querySelector<HTMLButtonElement>("#sf-analyze-all");
    if (analyzeBtn) {
      const show = unanalyzed > 0 || this.analyzing;
      analyzeBtn.classList.toggle("hidden", !show);
      analyzeBtn.textContent = this.analyzing ? this.analyzeProgress || "Стоп" : `Доразобрать (${Math.min(unanalyzed, 15)})`;
    }
    const unmuteBtn = this.root.querySelector<HTMLButtonElement>("#sf-unmute");
    if (unmuteBtn) {
      unmuteBtn.classList.toggle("hidden", this.mutedSenders.length === 0);
      unmuteBtn.textContent = `Скрытые (${this.mutedSenders.length})`;
    }
  }

  private renderTimeline(datesItems: SmartFeedItem[]): void {
    const el = this.root.querySelector<HTMLElement>("#sf-timeline");
    if (!el) return;
    const show = this.mode === "compact" || this.tab === "dates";
    el.classList.toggle("hidden", !show);
    if (!show) return;
    const now = new Date();
    const todayIso = toLocalIsoDate(now);
    const byDay = new Map<string, string[]>();
    for (const it of datesItems) {
      const iso = parseAnyDueIso(it.analysis?.due_date || it.analysis?.dates?.[0] || "", now);
      if (!iso) continue;
      const arr = byDay.get(iso) ?? [];
      const fin = classifyFinanceOrRisk(it.subject, it.analysis?.summary ?? "", it.analysis?.category ?? "");
      arr.push(iso <= todayIso ? "red" : fin.match ? "amber" : "blue");
      byDay.set(iso, arr);
    }
    const days = buildDeadlineDays(now, 14);
    el.innerHTML = days
      .map((d) => {
        const dots = (byDay.get(d.iso) ?? []).slice(0, 3);
        const on = this.selectedDayIso === d.iso;
        return `<button type="button" class="sf-day${on ? " on" : ""}${d.isWeekend ? " wk" : ""}" data-sf-day="${d.iso}">
          <span class="sf-day-wd">${d.wd}</span>
          <span class="sf-day-num">${d.day}</span>
          <span class="sf-day-dots">${dots.map((c) => `<i class="sf-dot ${c}"></i>`).join("")}</span>
        </button>`;
      })
      .join("");
  }

  private renderPreview(): void {
    const pv = this.root.querySelector<HTMLElement>("#sf-preview");
    if (!pv) return;
    const item = this.selectedKey ? this.findItemOrWaiting(this.selectedKey) : undefined;
    if (!item || this.tab === "tasks") {
      pv.classList.add("hidden");
      return;
    }
    pv.classList.remove("hidden");
    pv.classList.toggle("spacious", this.mode === "focus");
    const k = itemKey(item);
    const a = item.analysis;
    const fin = classifyFinanceOrRisk(item.subject, a?.summary ?? "", a?.category ?? "");
    const amount = extractAmount(`${item.subject} ${a?.summary ?? ""} ${this.previewCache.get(k) ?? ""}`);
    const due = a?.due_date || a?.dates?.[0] || "";
    const age = formatWaitAge(item.date);
    const email = extractEmailAddress(item.from);
    const radar = email ? this.radarCache.get(email) : undefined;
    const commit = a ? extractCommitment(a.tasks ?? [], a.summary ?? "") : "";
    const isWaiting = this.tab === "waiting";
    const replies = buildQuickReplies({
      sender: item.from,
      subject: item.subject,
      isWaiting,
      isFinance: fin.match,
    });
    const body =
      this.previewLoading && !this.previewCache.has(k)
        ? "Загружаю текст письма…"
        : this.previewCache.get(k) ?? "";

    const draftBox =
      this.activeDraftKey === k && this.activeDraftText
        ? `<div class="sf-draft-box">
             <textarea id="sf-draft-input" rows="3">${esc(this.activeDraftText)}</textarea>
             <div class="sf-draft-acts">
               <button type="button" class="sf-btn sf-pri" data-sf-pv="send-draft">Открыть в окне ответа</button>
               <button type="button" class="sf-btn sf-ghost" data-sf-pv="clear-draft">Скрыть</button>
             </div>
           </div>`
        : "";

    pv.innerHTML = `
      <div class="sf-pv-head">
        <div class="sf-pv-title-row">
          <div class="sf-pv-subj">${esc(item.subject)}</div>
          <span class="sf-age ${age.tone}">${esc(age.label)}</span>
        </div>
        <div class="sf-pv-meta">
          <strong>${esc(extractSenderName(item.from))}</strong>
          ${email ? `<span class="sf-mono">&lt;${esc(email)}&gt;</span>` : ""}
          <span class="sf-acc-tag">${esc(this.cb.accountLabel(item.folder))}</span>
        </div>
        ${amount || due || fin.match ? `
          <div class="sf-pv-tags">
            ${amount ? `<span class="sf-pill amber">${esc(amount)}</span>` : ""}
            ${due ? `<span class="sf-pill blue">Срок: ${esc(due)}</span>` : ""}
            ${fin.match ? `<span class="sf-pill">${esc(fin.tag)}</span>` : ""}
          </div>` : ""}
      </div>
      ${a?.summary ? `<div class="sf-pv-ai"><strong>Суть от ИИ:</strong> ${esc(a.summary)}</div>` : ""}
      ${radar && radar.items.length > 0 ? `
        <div class="sf-radar">
          <div class="sf-radar-head">
            <span>Клиентский радар</span>
            <span class="sf-muted">${radar.total} писем · по всем ящикам</span>
          </div>
          ${radar.items.slice(0, 3).map((r) => `
            <button type="button" class="sf-radar-row" data-sf-radar-folder="${esc(r.folder)}" data-sf-radar-uid="${r.uid}">
              <span class="sf-mono">${esc(this.cb.accountLabel(r.folder).split("@")[0])}@</span>
              <span class="sf-radar-subj">${esc(r.subject)}</span>
              <span class="sf-muted">${esc(this.cb.shortTime(r.date))}</span>
            </button>`).join("")}
        </div>` : ""}
      ${commit ? `
        <div class="sf-commit">
          <span><strong>Обязательство:</strong> ${esc(commit)}</span>
          <button type="button" class="sf-btn" data-sf-pv="cal">В календарь</button>
        </div>` : ""}
      <div class="sf-qreply">
        <div class="sf-qreply-lbl">Ответ в 1 клик (черновик на проверку)</div>
        <div class="sf-qreply-row">
          ${replies.map((q, idx) => `<button type="button" class="sf-btn" data-sf-qreply="${idx}">${esc(q.label)}</button>`).join("")}
        </div>
        ${draftBox}
      </div>
      <pre class="sf-pv-body">${esc(body)}</pre>
      <div class="sf-pv-foot">
        <button type="button" class="sf-btn sf-pri" data-sf-pv="reply">${isWaiting ? "Напомнить (R)" : "Ответить (R)"}</button>
        <button type="button" class="sf-btn" data-sf-pv="snz">Завтра (S)</button>
        <button type="button" class="sf-btn" data-sf-pv="mute">Не важно</button>
        <button type="button" class="sf-btn" data-sf-pv="done">Готово (E)</button>
        <span class="sf-sp"></span>
        <button type="button" class="sf-btn sf-ghost" data-sf-pv="open">В почту</button>
      </div>
    `;

    pv.querySelectorAll<HTMLButtonElement>("[data-sf-qreply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.sfQreply);
        const qr = replies[idx];
        if (!qr) return;
        this.activeDraftKey = k;
        this.activeDraftText = qr.draft;
        this.renderPreview();
      });
    });
    const draftIn = pv.querySelector<HTMLTextAreaElement>("#sf-draft-input");
    draftIn?.addEventListener("input", () => {
      this.activeDraftText = draftIn.value;
    });
    pv.querySelector("[data-sf-pv='send-draft']")?.addEventListener("click", () => {
      this.cb.onReply(item, this.activeDraftText);
    });
    pv.querySelector("[data-sf-pv='clear-draft']")?.addEventListener("click", () => {
      this.activeDraftKey = "";
      this.activeDraftText = "";
      this.renderPreview();
    });
    pv.querySelector("[data-sf-pv='reply']")?.addEventListener("click", () => {
      this.cb.onReply(item, this.activeDraftKey === k && this.activeDraftText ? this.activeDraftText : undefined);
    });
    pv.querySelector("[data-sf-pv='open']")?.addEventListener("click", () => this.cb.onOpenInMail(item));
    pv.querySelector("[data-sf-pv='cal']")?.addEventListener("click", () => {
      this.cb.onAddCalendar(item, due);
    });
    pv.querySelector("[data-sf-pv='snz']")?.addEventListener("click", () => void this.handleAction("snz-tomorrow", k));
    pv.querySelector("[data-sf-pv='mute']")?.addEventListener("click", () => void this.handleAction("mute", k));
    pv.querySelector("[data-sf-pv='done']")?.addEventListener("click", () => void this.handleAction("done", k));
    pv.querySelectorAll<HTMLButtonElement>("[data-sf-radar-folder]").forEach((rb) => {
      rb.addEventListener("click", () => {
        const f = rb.dataset.sfRadarFolder || "";
        const u = Number(rb.dataset.sfRadarUid || "0");
        const found = this.items.find((x) => x.folder === f && x.uid === u);
        if (found) this.cb.onOpenInMail(found);
        else {
          this.cb.onOpenInMail({
            ...item,
            folder: f,
            uid: u,
          });
        }
      });
    });
  }

  private renderCardHtml(it: SmartFeedItem, compact: boolean): string {
    const k = itemKey(it);
    const a = it.analysis;
    const sel = this.selectedKey === k;
    const fin = classifyFinanceOrRisk(it.subject, a?.summary ?? "", a?.category ?? "");
    const age = formatWaitAge(it.date);
    const amount = extractAmount(`${it.subject} ${a?.summary ?? ""}`);
    const due = a?.due_date || a?.dates?.[0] || "";
    const dueIso = parseAnyDueIso(due);
    const grp = urgencyGroupOf({
      dueIso,
      ageHours: age.hours,
      isFinance: fin.match,
      importance: a?.importance,
    });
    const stripe = grp === "hot" ? "red" : fin.match ? "amber" : this.tab === "noise" ? "slate" : "blue";
    const email = extractEmailAddress(it.from);

    if (compact) {
      return `<div class="sf-row ${stripe}${sel ? " selected" : ""}" data-sf-key="${esc(k)}">
        <div class="sf-row-main">
          <div class="sf-row-top">
            <span class="sf-c-from">${esc(extractSenderName(it.from))}</span>
            ${email ? `<span class="sf-mono sf-row-em">&lt;${esc(email)}&gt;</span>` : ""}
            ${amount ? `<span class="sf-pill amber">${esc(amount)}</span>` : ""}
            ${fin.match ? `<span class="sf-pill">${esc(fin.tag)}</span>` : ""}
          </div>
          <div class="sf-row-subj">${esc(it.subject)}</div>
        </div>
        <div class="sf-row-side">
          <button type="button" class="sf-ico-btn" data-sf-act="snz-tomorrow" data-sf-key="${esc(k)}" title="Завтра">◷</button>
          <button type="button" class="sf-ico-btn" data-sf-act="done" data-sf-key="${esc(k)}" title="Готово">✓</button>
          <span class="sf-age ${age.tone}">${esc(age.label)}</span>
        </div>
      </div>`;
    }

    return `<div class="sf-card ${stripe}${sel ? " selected" : ""}" data-sf-key="${esc(k)}">
      <div class="sf-c-top">
        <span class="sf-c-from">${esc(extractSenderName(it.from))}</span>
        ${email ? `<span class="sf-mono">&lt;${esc(email)}&gt;</span>` : ""}
        <span class="sf-sp"></span>
        ${amount ? `<span class="sf-pill amber">${esc(amount)}</span>` : ""}
        ${due ? `<span class="sf-pill blue">${esc(due)}</span>` : ""}
        ${fin.match && !amount ? `<span class="sf-pill">${esc(fin.tag)}</span>` : ""}
        <span class="sf-age ${age.tone}">${esc(age.label)}</span>
      </div>
      <div class="sf-c-subj">${esc(it.subject)}</div>
      ${a?.summary ? `<div class="sf-c-sum">${esc(a.summary)}</div>` : ""}
      <div class="sf-c-acts">
        <button type="button" class="sf-btn" data-sf-act="reply" data-sf-key="${esc(k)}">${this.tab === "waiting" ? "Напомнить" : "Ответить"}</button>
        ${this.tab === "dates" ? `<button type="button" class="sf-btn" data-sf-act="cal" data-sf-key="${esc(k)}">В календарь</button>` : ""}
        <button type="button" class="sf-btn" data-sf-act="snz-tomorrow" data-sf-key="${esc(k)}">Завтра</button>
        ${this.tab !== "waiting" ? `<button type="button" class="sf-btn sf-ghost" data-sf-act="mute" data-sf-key="${esc(k)}">Не важно</button>` : ""}
        <button type="button" class="sf-btn" data-sf-act="done" data-sf-key="${esc(k)}">Готово</button>
      </div>
    </div>`;
  }

  public render(): void {
    const b = this.buckets();
    const openTasks = b.tasks.filter((t) => !t.done).length;
    const doneToday = Object.keys(this.doneLocal).length + Object.keys(this.snoozed).length;
    const totalDay = doneToday + b.reply.length + b.waiting.length;
    const pct = totalDay > 0 ? Math.min(100, Math.round((doneToday / totalDay) * 100)) : 100;

    this.cb.onRefreshBadge?.(b.reply.length);
    this.renderHeaderControls(b.unanalyzed);

    const prog = this.root.querySelector<HTMLElement>("#sf-progress");
    if (prog) {
      prog.innerHTML = `<span class="sf-muted">Разобрано ${doneToday} из ${totalDay}</span><i class="sf-pbar"><b style="width:${pct}%"></b></i>`;
    }

    const un = this.root.querySelector<HTMLElement>("#sf-unanalyzed");
    if (un) {
      un.classList.toggle("hidden", b.unanalyzed === 0);
      un.textContent = `Не разобрано ИИ: ${b.unanalyzed}`;
    }

    // Briefing banner (mode A)
    const briefing = this.root.querySelector<HTMLElement>("#sf-briefing");
    if (briefing) {
      const show = this.mode === "cards";
      briefing.classList.toggle("hidden", !show);
      if (show) {
        const hotCount = b.reply.filter((x) => formatWaitAge(x.date).tone === "hot").length;
        briefing.innerHTML = `<strong>Утренний брифинг:</strong> требуют ответа ${b.reply.length}${hotCount > 0 ? ` (${hotCount} ждёт ≥3 дн)` : ""}, ждут ответа от других — ${b.waiting.length}, деньги и риски — ${b.finance.length}, рассылки — ${b.noise.length}.`;
      }
    }

    // Metric tiles (mode C)
    const tiles = this.root.querySelector<HTMLElement>("#sf-tiles");
    if (tiles) {
      const show = this.mode === "focus";
      tiles.classList.toggle("hidden", !show);
      if (show) {
        const tDefs: Array<[FeedTab, string, number, string]> = [
          ["reply", "Требует ответа", b.reply.length, "живые письма и срочное"],
          ["waiting", "Жду ответа", b.waiting.length, "отправлено > 2 дн назад"],
          ["finance", "Деньги и риски", b.finance.length, "счета, акты, ФН, ЭЦП"],
          ["dates", "Сроки и даты", b.dates.length, "ближайшие события"],
        ];
        tiles.innerHTML = tDefs
          .map(
            ([id, label, cnt, sub]) =>
              `<button type="button" class="sf-tile${this.tab === id ? " on" : ""}" data-sf-tab="${id}">
                <div class="sf-tile-top"><span>${label}</span><b>${cnt}</b></div>
                <div class="sf-tile-sub">${sub}</div>
              </button>`,
          )
          .join("");
      }
    }

    // Tabs (modes A and B, and quick access in C for tasks/noise)
    const tabsEl = this.root.querySelector<HTMLElement>("#sf-tabs");
    if (tabsEl) {
      const defs: Array<[FeedTab, string, number]> = [
        ["reply", "Требует ответа", b.reply.length],
        ["waiting", "Жду ответа", b.waiting.length],
        ["finance", "Деньги и риски", b.finance.length],
        ["dates", "Сроки и даты", b.dates.length],
        ["tasks", "Задачи / обещания", openTasks],
        ["noise", "Рассылки", b.noise.length],
      ];
      tabsEl.innerHTML = defs
        .map(
          ([id, label, cnt]) =>
            `<button type="button" class="sf-chip${this.tab === id ? " on" : ""}" data-sf-tab="${id}">${label}<span class="sf-cnt">${cnt}</span></button>`,
        )
        .join("");
    }

    this.renderTimeline(b.dates);

    const listEl = this.root.querySelector<HTMLElement>("#sf-list");
    if (!listEl) return;

    this.root.classList.toggle("sf-mode-focus", this.mode === "focus");
    this.root.classList.toggle("sf-mode-compact", this.mode === "compact");

    if (this.tab === "tasks") {
      if (b.tasks.length === 0) {
        listEl.innerHTML = `<div class="sf-empty">${b.unanalyzed > 0 ? `Задач в разобранных письмах нет (не разобрано ИИ: ${b.unanalyzed})` : "На сегодня задач и обязательств нет"}</div>`;
      } else {
        listEl.innerHTML = b.tasks
          .map(
            (t) => `<div class="sf-task${t.done ? " done" : ""}">
              <input type="checkbox" data-sf-task="${esc(t.key)}"${t.done ? " checked" : ""} />
              <div class="sf-task-body" data-sf-task-open="${esc(itemKey(t.item))}">
                <div class="sf-task-text">${esc(t.text)}</div>
                <div class="sf-task-meta">${esc(extractSenderName(t.item.from))} · ${esc(t.item.subject)}</div>
              </div>
              <button type="button" class="sf-btn" data-sf-act="cal" data-sf-key="${esc(itemKey(t.item))}">В календарь</button>
            </div>`,
          )
          .join("");
      }
      this.renderPreview();
      return;
    }

    const list = this.currentVisibleList();
    if (list.length === 0) {
      const msg = this.selectedDayIso
        ? "На выбранный день сроков нет."
        : b.unanalyzed > 0
        ? `В этой вкладке всё разобрано. Не разобрано ИИ: ${b.unanalyzed}.`
        : "На сегодня всё разобрано.";
      listEl.innerHTML = `<div class="sf-empty"><strong>${msg}</strong></div>`;
      this.renderPreview();
      return;
    }

    if (!this.selectedKey || !list.some((x) => itemKey(x) === this.selectedKey)) {
      this.selectedKey = itemKey(list[0]);
      void this.ensurePreviewAndRadar(list[0]);
    }

    const compact = this.mode === "compact";

    if (this.tab === "noise") {
      const stacks = clusterNoiseStacks(list);
      let html = `<div class="sf-noise-bar"><span>Банковские выписки, чеки и уведомления безопасности исключены из этого списка.</span><button type="button" class="sf-btn" data-sf-act="noise-all">Пометить все прочитанными (${list.length})</button></div>`;
      html += stacks
        .map((stk) => {
          if (stk.items.length === 1) return this.renderCardHtml(stk.items[0], compact);
          const exp = this.expandedStacks.has(stk.id);
          return `<div class="sf-stack">
            <div class="sf-stack-head">
              <span class="sf-stk-badge">×${stk.items.length}</span>
              <span class="sf-c-from">${esc(stk.sender)}</span>
              ${stk.email ? `<span class="sf-mono">&lt;${esc(stk.email)}&gt;</span>` : ""}
              <span class="sf-sp"></span>
              <button type="button" class="sf-btn" data-sf-stk-toggle="${esc(stk.id)}">${exp ? "Свернуть" : `Показать все (${stk.items.length})`}</button>
              <button type="button" class="sf-btn" data-sf-stk-read="${esc(stk.id)}">Прочитать все</button>
            </div>
            ${exp ? `<div class="sf-stack-body">${stk.items.map((it) => this.renderCardHtml(it, true)).join("")}</div>` : ""}
          </div>`;
        })
        .join("");
      listEl.innerHTML = html;
      this.renderPreview();
      return;
    }

    if (this.tab === "reply") {
      const nowDate = new Date();
      const groups = new Map<UrgencyGroup, SmartFeedItem[]>();
      for (const it of list) {
        const dueIso = parseAnyDueIso(it.analysis?.due_date || it.analysis?.dates?.[0] || "", nowDate);
        const fin = classifyFinanceOrRisk(it.subject, it.analysis?.summary ?? "", it.analysis?.category ?? "");
        const g = urgencyGroupOf({
          dueIso,
          ageHours: formatWaitAge(it.date).hours,
          isFinance: fin.match,
          importance: it.analysis?.importance,
          now: nowDate,
        });
        const arr = groups.get(g) ?? [];
        arr.push(it);
        groups.set(g, arr);
      }
      const order: UrgencyGroup[] = ["hot", "finance", "waiting_long", "today", "other"];
      listEl.innerHTML = order
        .filter((g) => groups.has(g))
        .map((g) => {
          const items = groups.get(g)!;
          return `<div class="sf-grp-head">${GROUP_TITLES[g]} <span>(${items.length})</span></div>${items.map((it) => this.renderCardHtml(it, compact)).join("")}`;
        })
        .join("");
      this.renderPreview();
      return;
    }

    listEl.innerHTML = list.map((it) => this.renderCardHtml(it, compact)).join("");
    this.renderPreview();
  }
}
