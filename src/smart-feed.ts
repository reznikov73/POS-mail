/** Smart Feed v3 («Умная лента») — simplified 3-zone triage across mailboxes (TASK-126). */
import { invoke } from "@tauri-apps/api/core";
import { shouldRenderTextAsHtml } from "./reader-state.ts";
import {
  buildDeadlineDays,
  buildQuickReplies,
  classifyFeedItem,
  classifyFinanceOrRisk,
  clusterNoiseStacks,
  compareAllMailNewestFirst,
  computeSnoozeOptions,
  computeWaitingItems,
  extractAmount,
  extractEmailAddress,
  extractSenderName,
  FEED_CATEGORY_META,
  FEED_CATEGORY_ORDER,
  formatBytesShort,
  formatDayGroupLabel,
  formatWaitAge,
  isMutedSender,
  isObviousSpam,
  parseAnyDueIso,
  toLocalIsoDate,
  type FeedCategory,
  type FeedPrimaryCategory,
  type NoiseStack,
  type SentLike,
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

interface AttachmentInfo {
  name: string;
  mime: string;
  size: number;
  index: number;
}

interface BodyPayload {
  uid: number;
  text?: string | null;
  html?: string | null;
  from_cache: boolean;
  truncated: boolean;
  attachments?: AttachmentInfo[];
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
  onMessagesMutated?: () => void;
  onWrapHtml?: (html: string) => string;
  shortTime: (raw: string) => string;
  accountLabel: (folderKey: string) => string;
  allMailLabel?: string;
}

type FeedTab = "reply" | "waiting" | "finance" | "tasks" | "noise" | "all";

interface AllMailMeta {
  categories: FeedCategory[];
  primary: FeedPrimaryCategory;
  isWaiting: boolean;
}

interface UndoEntry {
  text: string;
  revert: () => void;
  commit?: () => Promise<void>;
  timer: number | null;
}

const SNOOZE_KEY = "soroka.feedSnoozed.v1";
const DONE_KEY = "soroka.feedDone.v1";
const DONE_TASKS_KEY = "soroka.feedTasksDone.v1";
const MUTED_KEY = "soroka.feedMutedSenders.v1";
const UNDO_DELAY_MS = 5000;

const ICO_CHECK =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.4 11.6 12.8 4.8"/></svg>';
const ICO_CLOCK =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.4"/></svg>';
const ICO_TRASH =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.4h10.4M6 4.4V3h4v1.4M4.6 4.4l.6 8.4h5.6l.6-8.4"/></svg>';
const ICO_SPAM =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 13 4.2v3.6c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6V4.2L8 2.2Z"/><path d="M8 5.4v3.2M8 11h.01"/></svg>';
const ICO_REPLY =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.4 4.2 2.8 7.8l3.6 3.6"/><path d="M3 7.8h6.2a4 4 0 0 1 4 4v.4"/></svg>';
const ICO_CLIP =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 5.2 6.2 9.8a1.6 1.6 0 0 0 2.3 2.3l5-5a3.2 3.2 0 0 0-4.6-4.6l-5.3 5.3a4.8 4.8 0 0 0 6.8 6.8l4.4-4.4"/></svg>';
const ICO_REFRESH =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.46-3.54L13 6"/><path d="M13 3.2V6h-2.8"/></svg>';
const ICO_MORE =
  '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>';
const ICO_CHEV_R =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.8 10.2 8 6 12.2"/></svg>';
const ICO_CHEV_D =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.8 6 8 10.2 12.2 6"/></svg>';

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

function extractDomain(raw: string): string {
  const email = extractEmailAddress(raw);
  const at = email.indexOf("@");
  return at >= 0 ? email.slice(at + 1).toLowerCase() : "";
}

function shortAccountPrefix(label: string): string {
  const at = label.indexOf("@");
  return at > 0 ? `${label.slice(0, at)}@` : label;
}

interface Buckets {
  reply: SmartFeedItem[];
  waiting: SmartFeedItem[];
  finance: SmartFeedItem[];
  tasks: Array<{ item: SmartFeedItem; text: string; done: boolean; id: string }>;
  noise: SmartFeedItem[];
  all: SmartFeedItem[];
  allMeta: Map<string, AllMailMeta>;
  allCounts: Record<FeedCategory, number>;
  unanalyzed: number;
}

interface NoiseRowEntry {
  kind: "stack" | "single";
  key: string;
  lead: SmartFeedItem;
  items: SmartFeedItem[];
  stack?: NoiseStack<SmartFeedItem>;
}

export class SmartFeedController {
  private root: HTMLElement;
  private cb: SmartFeedCallbacks;
  private allItems: SmartFeedItem[] = [];
  private sentItems: SentLike[] = [];
  private removedKeys = new Set<string>();
  private tab: FeedTab = "reply";
  private allChipFilter: "all" | FeedCategory = "all";
  private accountFilter = "all";
  private selectedKey = "";
  private showDates = false;
  private selectedDayIso = "";
  private showHtml = false;
  private radarOpen = false;
  private repliesOpen = false;
  private draftText: string | null = null;
  private snoozeMenuOpen = false;
  private moreMenuOpen = false;
  private loading = false;
  private bodyCache = new Map<string, BodyPayload>();
  private bodyLoading = false;
  private radarCache = new Map<string, SenderHistoryDto>();
  private snoozed: Record<string, number>;
  private doneLocal: Record<string, number>;
  private doneTasks: Record<string, boolean>;
  private mutedSenders: string[];
  private analyzing = false;
  private analyzeCancel = false;
  private analyzeProgress = "";
  private undoEntry: UndoEntry | null = null;
  private onKeyBound: (e: KeyboardEvent) => void;
  private onDocClickBound: (e: MouseEvent) => void;
  private onBeforeUnloadBound: () => void;

  constructor(root: HTMLElement, cb: SmartFeedCallbacks) {
    this.root = root;
    this.cb = cb;
    this.snoozed = loadJson<Record<string, number>>(SNOOZE_KEY, {});
    this.doneLocal = loadJson<Record<string, number>>(DONE_KEY, {});
    this.doneTasks = loadJson<Record<string, boolean>>(DONE_TASKS_KEY, {});
    this.mutedSenders = loadJson<string[]>(MUTED_KEY, []);
    this.onKeyBound = (e) => this.handleKeydown(e);
    this.onDocClickBound = (e) => this.handleDocClick(e);
    this.onBeforeUnloadBound = () => this.flushPending();
    this.mountShell();
    document.addEventListener("keydown", this.onKeyBound);
    document.addEventListener("click", this.onDocClickBound);
    window.addEventListener("beforeunload", this.onBeforeUnloadBound);
  }

  public dispose(): void {
    this.flushPending();
    document.removeEventListener("keydown", this.onKeyBound);
    document.removeEventListener("click", this.onDocClickBound);
    window.removeEventListener("beforeunload", this.onBeforeUnloadBound);
  }

  public flushPending(): void {
    if (!this.undoEntry) return;
    const entry = this.undoEntry;
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.undoEntry = null;
    this.hideUndoBar();
    if (entry.commit) {
      void entry.commit();
    }
  }

  private isVisible(): boolean {
    return !this.root.classList.contains("hidden");
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="sf-bar">
        <div id="sf-tabs" class="sf-tabs" role="tablist" aria-label="Разделы ленты"></div>
        <div class="sf-bar-right">
          <select id="sf-acc-filter" class="sf-acc-select" aria-label="Фильтр по ящику">
            <option value="all">Все ящики</option>
          </select>
          <button type="button" id="sf-analyze-all" class="sf-btn hidden"></button>
          <button type="button" id="sf-unmute" class="sf-btn sf-ghost hidden" title="Вернуть скрытых отправителей"></button>
          <button type="button" id="sf-refresh" class="sf-ico-rect" aria-label="Обновить ленту" title="Обновить ленту">${ICO_REFRESH}</button>
        </div>
      </div>
      <div id="sf-dates-bar" class="sf-dates-bar hidden"></div>
      <div id="sf-all-chips" class="sf-all-chips hidden" role="group" aria-label="Фильтр по категориям"></div>
      <div class="sf-body">
        <div id="sf-list" class="sf-list"></div>
        <aside id="sf-preview" class="sf-preview"></aside>
      </div>
      <div class="sf-foot">
        <span>J / K — выбор · R — ответить · E — готово · S — завтра · Delete — удалить · Ctrl+Z — отмена</span>
        <span id="sf-unanalyzed" class="sf-unanalyzed hidden"></span>
      </div>
      <div id="sf-undo" class="sf-undo hidden">
        <span id="sf-undo-text"></span>
        <button type="button" id="sf-undo-btn">Отменить</button>
      </div>
    `;

    this.root.querySelector("#sf-refresh")?.addEventListener("click", () => {
      void this.load();
    });

    this.root.querySelector<HTMLSelectElement>("#sf-acc-filter")?.addEventListener("change", (e) => {
      this.accountFilter = (e.target as HTMLSelectElement).value || "all";
      this.selectedDayIso = "";
      this.selectedKey = "";
      this.resetPreviewPanels();
      this.render();
    });

    this.root.querySelector("#sf-analyze-all")?.addEventListener("click", () => {
      if (this.analyzing) {
        this.analyzeCancel = true;
        return;
      }
      void this.runBatchAnalyze();
    });

    this.root.querySelector("#sf-unmute")?.addEventListener("click", () => {
      this.mutedSenders = [];
      saveJson(MUTED_KEY, this.mutedSenders);
      this.cb.onToast("Скрытые отправители снова показаны в ленте");
      this.render();
    });

    this.root.querySelector("#sf-undo-btn")?.addEventListener("click", () => {
      this.triggerUndo();
    });

    this.root.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const tabBtn = target.closest<HTMLButtonElement>("[data-sf-tab]");
      if (tabBtn) {
        const next = tabBtn.dataset.sfTab as FeedTab;
        if (next && next !== this.tab) {
          this.tab = next;
          this.selectedDayIso = "";
          if (next !== "all") this.allChipFilter = "all";
          this.selectedKey = "";
          this.resetPreviewPanels();
          this.render();
          this.ensurePreviewData();
        }
        return;
      }

      const chipBtn = target.closest<HTMLButtonElement>("[data-sf-chip]");
      if (chipBtn) {
        const val = (chipBtn.dataset.sfChip || "all") as "all" | FeedCategory;
        this.allChipFilter = val === "all" || this.allChipFilter === val ? "all" : val;
        this.selectedKey = "";
        this.resetPreviewPanels();
        this.render();
        this.ensurePreviewData();
        return;
      }

      const dayBtn = target.closest<HTMLButtonElement>("[data-sf-day]");
      if (dayBtn) {
        const iso = dayBtn.dataset.sfDay ?? "";
        this.selectedDayIso = this.selectedDayIso === iso ? "" : iso;
        this.selectedKey = "";
        this.render();
        return;
      }

      if (target.closest("[data-sf-dates-toggle]")) {
        this.showDates = !this.showDates;
        this.render();
        return;
      }

      if (target.closest("[data-sf-dates-reset]")) {
        this.selectedDayIso = "";
        this.render();
        return;
      }

      const rowAct = target.closest<HTMLButtonElement>("[data-sf-row-act]");
      if (rowAct) {
        e.stopPropagation();
        const act = rowAct.dataset.sfRowAct ?? "";
        const key = rowAct.dataset.sfKey ?? "";
        this.handleRowAction(act, key);
        return;
      }

      const row = target.closest<HTMLElement>("[data-sf-key]");
      if (row) {
        const k = row.dataset.sfKey ?? "";
        if (k && k !== this.selectedKey) {
          this.selectedKey = k;
          this.resetPreviewPanels();
          this.render();
          this.ensurePreviewData();
        }
      }
    });
  }

  private handleDocClick(e: MouseEvent): void {
    if (!this.snoozeMenuOpen && !this.moreMenuOpen) return;
    const t = e.target as HTMLElement;
    if (!t.closest(".sf-dd-wrap")) {
      this.snoozeMenuOpen = false;
      this.moreMenuOpen = false;
      this.renderPreview();
    }
  }

  private resetPreviewPanels(): void {
    this.showHtml = false;
    this.radarOpen = false;
    this.repliesOpen = false;
    this.draftText = null;
    this.snoozeMenuOpen = false;
    this.moreMenuOpen = false;
  }

  private pruneExpiredMaps(): void {
    const now = Date.now();
    let changed = false;
    for (const [k, until] of Object.entries(this.snoozed)) {
      if (until <= now) {
        delete this.snoozed[k];
        changed = true;
      }
    }
    if (changed) saveJson(SNOOZE_KEY, this.snoozed);
  }

  public async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const listEl = this.root.querySelector<HTMLElement>("#sf-list");
    if (listEl && this.allItems.length === 0) {
      listEl.innerHTML = '<div class="sf-empty">Загружаю ленту…</div>';
    }
    try {
      this.pruneExpiredMaps();
      const [items, sent] = await Promise.all([
        invoke<SmartFeedItem[]>("get_smart_feed_items"),
        invoke<SentLike[]>("get_smart_feed_sent").catch(() => [] as SentLike[]),
      ]);
      this.allItems = items.filter((it) => !this.removedKeys.has(itemKey(it)));
      this.sentItems = sent;
      this.renderAccountFilter();
      this.render();
      this.ensurePreviewData();
    } catch (err) {
      this.cb.onToast(`Не удалось загрузить Умную ленту: ${String(err)}`);
    } finally {
      this.loading = false;
    }
  }

  private accountMatches(folder: string): boolean {
    if (this.accountFilter === "all") return true;
    return this.cb.accountLabel(folder) === this.accountFilter;
  }

  private renderAccountFilter(): void {
    const sel = this.root.querySelector<HTMLSelectElement>("#sf-acc-filter");
    if (!sel) return;
    const accounts = new Set<string>();
    for (const it of this.allItems) accounts.add(this.cb.accountLabel(it.folder));
    for (const s of this.sentItems) accounts.add(this.cb.accountLabel(s.folder));
    const sorted = Array.from(accounts).filter(Boolean).sort();
    if (this.accountFilter !== "all" && !sorted.includes(this.accountFilter)) {
      this.accountFilter = "all";
    }
    sel.innerHTML = [
      `<option value="all"${this.accountFilter === "all" ? " selected" : ""}>Все ящики</option>`,
      ...sorted.map(
        (acc) =>
          `<option value="${esc(acc)}"${this.accountFilter === acc ? " selected" : ""}>${esc(acc)}</option>`,
      ),
    ].join("");
  }

  private isSuppressed(it: SmartFeedItem): boolean {
    const k = itemKey(it);
    if (this.removedKeys.has(k)) return true;
    if (this.doneLocal[k]) return true;
    const snz = this.snoozed[k];
    if (snz && snz > Date.now()) return true;
    if (isMutedSender(it.from, this.mutedSenders)) return true;
    return false;
  }

  private itemDueIso(it: SmartFeedItem): string {
    const a = it.analysis;
    if (a?.due_date) {
      const p = parseAnyDueIso(a.due_date);
      if (p) return p;
    }
    if (a?.dates?.length) {
      for (const d of a.dates) {
        const p = parseAnyDueIso(d);
        if (p) return p;
      }
    }
    return "";
  }

  private itemDueLabel(it: SmartFeedItem): string {
    const raw = it.analysis?.due_date || it.analysis?.dates?.[0] || "";
    if (!raw) return "";
    return raw.length > 18 ? raw.slice(0, 18) : raw;
  }

  private buckets(): Buckets {
    const reply: SmartFeedItem[] = [];
    const finance: SmartFeedItem[] = [];
    const noise: SmartFeedItem[] = [];
    const tasks: Buckets["tasks"] = [];
    const all: SmartFeedItem[] = [];
    const allMeta = new Map<string, AllMailMeta>();
    const allCounts: Record<FeedCategory, number> = {
      reply: 0,
      waiting: 0,
      finance: 0,
      task: 0,
      noise: 0,
      unparsed: 0,
    };
    let unanalyzed = 0;

    for (const it of this.allItems) {
      if (!this.accountMatches(it.folder)) continue;
      if (this.isSuppressed(it)) continue;
      const a = it.analysis;
      const due = a ? this.itemDueIso(it) : "";
      const cls = classifyFeedItem({
        from: it.from,
        subject: it.subject,
        seen: it.seen,
        hasDue: Boolean(due),
        analysis: a,
      });

      if (!a) {
        unanalyzed += 1;
        if (!cls.isNoisy) {
          reply.push(it);
        } else {
          noise.push(it);
        }
      } else {
        if (cls.isNoisy) {
          noise.push(it);
        } else {
          if (cls.wantsReply) reply.push(it);
          if (cls.inFinance) finance.push(it);
        }
        a.tasks.forEach((t, idx) => {
          const id = `${itemKey(it)}::t${idx}`;
          tasks.push({ item: it, text: t, done: Boolean(this.doneTasks[id]), id });
        });
      }

      const key = itemKey(it);
      if (!allMeta.has(key)) {
        allMeta.set(key, {
          categories: cls.categories,
          primary: cls.primary,
          isWaiting: false,
        });
        for (const cat of cls.categories) allCounts[cat] += 1;
        all.push(it);
      }
    }

    // Waiting: outgoing sent items older than 48h without reply
    const receivedForWaiting = this.allItems.map((it) => ({
      folder: it.folder,
      uid: it.uid,
      from: it.from,
      subject: it.subject,
      date: it.date,
      thread_key: it.thread_key,
    }));
    const waitingSent = computeWaitingItems(
      this.sentItems.filter((s) => this.accountMatches(s.folder)),
      receivedForWaiting,
      Date.now(),
      48,
    );
    const waiting: SmartFeedItem[] = waitingSent
      .map((s) => ({
        folder: s.folder,
        uid: s.uid,
        from: s.to || "Получатель",
        subject: s.subject,
        date: s.date,
        seen: true,
        flagged: false,
        has_attachments: false,
        thread_key: s.thread_key,
        analysis: null,
      }))
      .filter((it) => !this.isSuppressed(it));

    for (const w of waiting) {
      const key = itemKey(w);
      if (!allMeta.has(key)) {
        allMeta.set(key, { categories: ["waiting"], primary: "waiting", isWaiting: true });
        allCounts.waiting += 1;
        all.push(w);
      }
    }

    all.sort(compareAllMailNewestFirst);

    const sortByUrgency = (arr: SmartFeedItem[]) =>
      arr.sort((a, b) => {
        const aHot = a.analysis?.importance === "high" ? 0 : 1;
        const bHot = b.analysis?.importance === "high" ? 0 : 1;
        if (aHot !== bHot) return aHot - bHot;
        const ta = Date.parse(a.date) || 0;
        const tb = Date.parse(b.date) || 0;
        return ta - tb; // older waiting messages first
      });

    sortByUrgency(reply);
    sortByUrgency(finance);

    // Push obvious spam to the top of noise so it's easy to clear fast
    noise.sort((a, b) => {
      const sa = isObviousSpam({
        from: a.from,
        subject: a.subject,
        summary: a.analysis?.summary,
        category: a.analysis?.category,
      })
        ? 0
        : 1;
      const sb = isObviousSpam({
        from: b.from,
        subject: b.subject,
        summary: b.analysis?.summary,
        category: b.analysis?.category,
      })
        ? 0
        : 1;
      if (sa !== sb) return sa - sb;
      return (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);
    });

    return { reply, waiting, finance, tasks, noise, all, allMeta, allCounts, unanalyzed };
  }

  private buildNoiseEntries(items: SmartFeedItem[]): NoiseRowEntry[] {
    const groups = clusterNoiseStacks(items);
    const out: NoiseRowEntry[] = [];
    for (const stk of groups) {
      if (stk.items.length > 1) {
        out.push({
          kind: "stack",
          key: `stack::${stk.id}`,
          lead: stk.items[0],
          items: stk.items,
          stack: stk,
        });
      } else {
        const single = stk.items[0];
        out.push({ kind: "single", key: itemKey(single), lead: single, items: [single] });
      }
    }
    out.sort((a, b) => {
      const aSpam =
        a.kind === "single" &&
        isObviousSpam({
          from: a.lead.from,
          subject: a.lead.subject,
          summary: a.lead.analysis?.summary,
          category: a.lead.analysis?.category,
        })
          ? 0
          : 1;
      const bSpam =
        b.kind === "single" &&
        isObviousSpam({
          from: b.lead.from,
          subject: b.lead.subject,
          summary: b.lead.analysis?.summary,
          category: b.lead.analysis?.category,
        })
          ? 0
          : 1;
      if (aSpam !== bSpam) return aSpam - bSpam;
      return (Date.parse(b.lead.date) || 0) - (Date.parse(a.lead.date) || 0);
    });
    return out;
  }

  private visibleFinance(items: SmartFeedItem[]): SmartFeedItem[] {
    if (!this.selectedDayIso) return items;
    return items.filter((it) => this.itemDueIso(it) === this.selectedDayIso);
  }

  private visibleAll(b: Buckets): SmartFeedItem[] {
    if (this.allChipFilter === "all") return b.all;
    return b.all.filter((it) => b.allMeta.get(itemKey(it))?.categories.includes(this.allChipFilter as FeedCategory));
  }

  private activeEntries(b: Buckets): Array<{ key: string; lead: SmartFeedItem; items: SmartFeedItem[]; stack?: NoiseStack<SmartFeedItem> }> {
    if (this.tab === "tasks") return [];
    if (this.tab === "noise") {
      return this.buildNoiseEntries(b.noise);
    }
    const list =
      this.tab === "all"
        ? this.visibleAll(b)
        : this.tab === "reply"
        ? b.reply
        : this.tab === "waiting"
        ? b.waiting
        : this.visibleFinance(b.finance);
    return list.map((it) => ({ key: itemKey(it), lead: it, items: [it] }));
  }

  private selectedEntry(b: Buckets) {
    const entries = this.activeEntries(b);
    if (!entries.length) return null;
    return entries.find((e) => e.key === this.selectedKey) ?? entries[0];
  }

  private nextKeyAfter(b: Buckets, currentKey: string): string {
    const entries = this.activeEntries(b);
    const idx = entries.findIndex((e) => e.key === currentKey);
    if (idx < 0) return entries[0]?.key ?? "";
    return entries[idx + 1]?.key ?? entries[idx - 1]?.key ?? "";
  }

  private renderHeaderControls(b: Buckets): void {
    const analyzeBtn = this.root.querySelector<HTMLButtonElement>("#sf-analyze-all");
    if (analyzeBtn) {
      if (this.analyzing) {
        analyzeBtn.classList.remove("hidden");
        analyzeBtn.textContent = this.analyzeProgress || "Стоп";
      } else if (b.unanalyzed > 0) {
        analyzeBtn.classList.remove("hidden");
        analyzeBtn.textContent = `Доразобрать (${b.unanalyzed})`;
      } else {
        analyzeBtn.classList.add("hidden");
      }
    }

    const unmuteBtn = this.root.querySelector<HTMLButtonElement>("#sf-unmute");
    if (unmuteBtn) {
      if (this.mutedSenders.length > 0) {
        unmuteBtn.classList.remove("hidden");
        unmuteBtn.textContent = `Скрытые (${this.mutedSenders.length})`;
      } else {
        unmuteBtn.classList.add("hidden");
      }
    }

    const footUn = this.root.querySelector<HTMLElement>("#sf-unanalyzed");
    if (footUn) {
      if (b.unanalyzed > 0) {
        footUn.classList.remove("hidden");
        footUn.textContent = `Ещё не разобрано ИИ: ${b.unanalyzed}`;
      } else {
        footUn.classList.add("hidden");
      }
    }
  }

  private renderTabs(b: Buckets): void {
    const tabsEl = this.root.querySelector<HTMLElement>("#sf-tabs");
    if (!tabsEl) return;
    const defs: Array<{ id: FeedTab; label: string; count: number }> = [
      { id: "reply", label: "Нужен ответ", count: b.reply.length },
      { id: "waiting", label: "Жду ответа", count: b.waiting.length },
      { id: "finance", label: "Деньги и сроки", count: b.finance.length },
      { id: "tasks", label: "Задачи", count: b.tasks.filter((t) => !t.done).length },
      { id: "noise", label: "Рассылки и спам", count: this.buildNoiseEntries(b.noise).length },
      { id: "all", label: this.cb.allMailLabel || "All mail", count: b.all.length },
    ];
    tabsEl.innerHTML = defs
      .map(
        (d) =>
          `<button type="button" role="tab" aria-selected="${this.tab === d.id}" class="sf-tab${this.tab === d.id ? " on" : ""}" data-sf-tab="${d.id}">` +
          `<span>${d.label}</span><span class="sf-cnt">${d.count}</span></button>`,
      )
      .join("");
  }

  private renderDatesBar(b: Buckets): void {
    const bar = this.root.querySelector<HTMLElement>("#sf-dates-bar");
    if (!bar) return;
    if (this.tab !== "finance") {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const days = buildDeadlineDays(new Date(), 14);
    const countByIso = new Map<string, number>();
    for (const it of b.finance) {
      const iso = this.itemDueIso(it);
      if (iso) countByIso.set(iso, (countByIso.get(iso) ?? 0) + 1);
    }
    const filterLabel = this.selectedDayIso ? ` · выбрано: ${esc(this.selectedDayIso)}` : "";
    const grid = this.showDates
      ? `<div class="sf-timeline">${days
          .map((d) => {
            const cnt = countByIso.get(d.iso) ?? 0;
            const on = this.selectedDayIso === d.iso;
            return `<button type="button" class="sf-day${on ? " on" : ""}${d.isWeekend ? " wk" : ""}" data-sf-day="${d.iso}">
              <span class="sf-day-wd">${d.wd}</span>
              <span class="sf-day-num">${d.day}</span>
              <span class="sf-day-cnt${cnt > 0 ? " has" : ""}">${cnt > 0 ? cnt : ""}</span>
            </button>`;
          })
          .join("")}</div>`
      : "";
    bar.innerHTML = `
      <div class="sf-dates-head">
        <button type="button" class="sf-link-btn" data-sf-dates-toggle>
          <span class="sf-chev">${this.showDates ? ICO_CHEV_D : ICO_CHEV_R}</span>
          <span>Календарь сроков на 14 дней${filterLabel}</span>
        </button>
        ${this.selectedDayIso ? `<button type="button" class="sf-link-accent" data-sf-dates-reset>Сбросить дату</button>` : ""}
      </div>
      ${grid}
    `;
  }

  private renderAllChips(b: Buckets): void {
    const bar = this.root.querySelector<HTMLElement>("#sf-all-chips");
    if (!bar) return;
    if (this.tab !== "all") {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const chips: Array<{ id: "all" | FeedCategory; label: string; count: number }> = [
      { id: "all", label: "Все", count: b.all.length },
      ...FEED_CATEGORY_ORDER.map((cat) => ({
        id: cat,
        label: FEED_CATEGORY_META[cat].chipLabel,
        count: b.allCounts[cat],
      })),
    ];
    bar.innerHTML = chips
      .map((c) => {
        const active = this.allChipFilter === c.id;
        const dot =
          c.id === "all"
            ? ""
            : `<span class="sf-chip-dot sf-cat-dot-${c.id}" aria-hidden="true"></span>`;
        return `<button type="button" class="sf-chip${active ? " on" : ""}" data-sf-chip="${c.id}" aria-pressed="${active}">${dot}<span>${esc(c.label)}</span><span class="sf-chip-cnt">${c.count}</span></button>`;
      })
      .join("");
  }

  private render(): void {
    const b = this.buckets();
    this.cb.onRefreshBadge?.(b.reply.length);
    this.renderHeaderControls(b);
    this.renderTabs(b);
    this.renderDatesBar(b);
    this.renderAllChips(b);

    const listEl = this.root.querySelector<HTMLElement>("#sf-list");
    const pvEl = this.root.querySelector<HTMLElement>("#sf-preview");
    const bodyEl = this.root.querySelector<HTMLElement>(".sf-body");
    if (!listEl || !pvEl || !bodyEl) return;

    if (this.tab === "tasks") {
      bodyEl.classList.add("sf-tasks-mode");
      pvEl.classList.add("hidden");
      this.renderTasksList(listEl, b);
      return;
    }

    bodyEl.classList.remove("sf-tasks-mode");
    pvEl.classList.remove("hidden");

    const entries = this.activeEntries(b);
    if (!entries.length) {
      listEl.innerHTML = `<div class="sf-empty"><strong>Здесь всё разобрано</strong><span>В этой вкладке писем не осталось.</span></div>`;
      pvEl.innerHTML = `<div class="sf-empty">Выберите письмо слева</div>`;
      this.selectedKey = "";
      return;
    }

    const active = this.selectedEntry(b)!;
    this.selectedKey = active.key;

    const isAllTab = this.tab === "all";
    const now = new Date();
    let prevDayLabel = "";
    listEl.innerHTML = entries
      .map((entry) => {
        const it = entry.lead;
        const sel = entry.key === this.selectedKey;
        const age = formatWaitAge(it.date);
        const sender = extractSenderName(it.from);
        const acc = shortAccountPrefix(this.cb.accountLabel(it.folder));
        const a = it.analysis;
        const meta = isAllTab ? b.allMeta.get(itemKey(it)) : undefined;
        const fin = classifyFinanceOrRisk(it.subject, a?.summary ?? "", a?.category ?? "");
        const amount = extractAmount(`${it.subject} ${a?.summary ?? ""}`);
        const due = this.itemDueLabel(it);
        const spam =
          (this.tab === "noise" || (isAllTab && meta?.primary === "noise")) &&
          !entry.stack &&
          isObviousSpam({
            from: it.from,
            subject: it.subject,
            summary: a?.summary,
            category: a?.category,
          });
        const isWaitingRow = this.tab === "waiting" || Boolean(meta?.isWaiting);
        const isHot = a?.importance === "high" || age.tone === "hot";

        const metaParts: string[] = [];
        if (isAllTab && meta) {
          for (const cat of meta.categories.slice(0, 2)) {
            metaParts.push(
              `<span class="sf-cat-badge sf-cat-${cat}">${esc(FEED_CATEGORY_META[cat].label)}</span>`,
            );
          }
        }
        if (spam) {
          metaParts.push(`<span class="sf-meta-danger">Похоже на спам</span>`);
        } else if (isWaitingRow) {
          metaParts.push(`<span class="sf-meta-warn">Нет ответа ${esc(age.label)}</span>`);
        } else if (!isAllTab && a?.importance === "high") {
          metaParts.push(`<span class="sf-meta-danger">Срочно</span>`);
        } else if (!isAllTab && fin.match) {
          metaParts.push(`<span class="sf-meta-warn">${esc(fin.tag)}</span>`);
        }
        if (amount) metaParts.push(`<span class="sf-meta-mono">${esc(amount)}</span>`);
        if (due) metaParts.push(`<span>${esc(due)}</span>`);
        if (entry.stack) metaParts.push(`<span>${entry.items.length} писем</span>`);
        if (it.has_attachments) {
          metaParts.push(`<span class="sf-meta-ico">${ICO_CLIP}</span>`);
        }
        if (acc) metaParts.push(`<span class="sf-meta-acc">${esc(acc)}</span>`);

        const subjectLine = entry.stack
          ? `${it.subject} (×${entry.items.length})`
          : it.subject;
        const summaryLine =
          isAllTab && a?.summary
            ? `<div class="sf-row-summary">${esc(a.summary)}</div>`
            : "";

        let dayHead = "";
        if (isAllTab) {
          const dayLabel = formatDayGroupLabel(it.date, now);
          if (dayLabel !== prevDayLabel) {
            prevDayLabel = dayLabel;
            dayHead = `<div class="sf-day-group">${esc(dayLabel)}</div>`;
          }
        }

        const timeLabel = isAllTab ? this.cb.shortTime(it.date) || age.label : age.label;
        const rowCls = `sf-row${sel ? " selected" : ""}${isAllTab ? " sf-row-all" : ""}`;
        const catAttr = isAllTab && meta ? ` data-sf-cat="${meta.primary}"` : "";

        return `${dayHead}
          <div class="${rowCls}" data-sf-key="${esc(entry.key)}"${catAttr} tabindex="0">
            <div class="sf-row-top">
              <span class="sf-row-from">${esc(sender)}</span>
              <span class="sf-age${isHot && !isAllTab ? " hot" : age.tone === "warn" && !isAllTab ? " warn" : ""}">${esc(timeLabel)}</span>
            </div>
            <div class="sf-row-subj">${esc(subjectLine)}</div>
            ${summaryLine}
            <div class="sf-row-meta">${metaParts.join(isAllTab ? " " : '<span class="sf-sep">·</span>')}</div>
            <div class="sf-row-acts">
              <button type="button" class="sf-r-ico ok" data-sf-row-act="done" data-sf-key="${esc(entry.key)}" title="Готово (E)" aria-label="Готово">${ICO_CHECK}</button>
              <button type="button" class="sf-r-ico" data-sf-row-act="snz" data-sf-key="${esc(entry.key)}" title="Отложить на завтра (S)" aria-label="Отложить">${ICO_CLOCK}</button>
              <button type="button" class="sf-r-ico danger" data-sf-row-act="del" data-sf-key="${esc(entry.key)}" title="Удалить в корзину (Delete)" aria-label="Удалить">${ICO_TRASH}</button>
            </div>
          </div>
        `;
      })
      .join("");

    this.renderPreview(b);
  }

  private renderTasksList(listEl: HTMLElement, b: Buckets): void {
    if (!b.tasks.length) {
      listEl.innerHTML = `<div class="sf-empty"><strong>Задач нет</strong><span>${
        b.unanalyzed > 0
          ? `В разобранных письмах задач не найдено (не разобрано ИИ: ${b.unanalyzed}).`
          : "Все задачи из писем закрыты."
      }</span></div>`;
      return;
    }
    listEl.innerHTML = `<div class="sf-tasks-wrap">${b.tasks
      .map((t) => {
        const due = this.itemDueLabel(t.item);
        return `
          <div class="sf-task${t.done ? " done" : ""}">
            <button type="button" class="sf-chk${t.done ? " on" : ""}" data-sf-task-chk="${esc(t.id)}" aria-label="${t.done ? "Снять отметку" : "Выполнено"}">${t.done ? ICO_CHECK : ""}</button>
            <div class="sf-task-body" data-sf-task-open="${esc(itemKey(t.item))}">
              <div class="sf-task-text">${esc(t.text)}</div>
              <div class="sf-task-meta">${esc(extractSenderName(t.item.from))} · ${esc(t.item.subject)}${due ? ` · ${esc(due)}` : ""}</div>
            </div>
            <button type="button" class="sf-btn" data-sf-task-cal="${esc(itemKey(t.item))}">В календарь</button>
          </div>
        `;
      })
      .join("")}</div>`;

    listEl.querySelectorAll<HTMLButtonElement>("[data-sf-task-chk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.sfTaskChk ?? "";
        this.doneTasks[id] = !this.doneTasks[id];
        saveJson(DONE_TASKS_KEY, this.doneTasks);
        this.render();
      });
    });
    listEl.querySelectorAll<HTMLElement>("[data-sf-task-open]").forEach((el) => {
      el.addEventListener("click", () => {
        const key = el.dataset.sfTaskOpen ?? "";
        const it = this.allItems.find((x) => itemKey(x) === key);
        if (it) this.cb.onOpenInMail(it);
      });
    });
    listEl.querySelectorAll<HTMLButtonElement>("[data-sf-task-cal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.sfTaskCal ?? "";
        const it = this.allItems.find((x) => itemKey(x) === key);
        if (it) this.cb.onAddCalendar(it, this.itemDueLabel(it));
      });
    });
  }

  private renderPreview(bArg?: Buckets): void {
    const pv = this.root.querySelector<HTMLElement>("#sf-preview");
    if (!pv) return;
    const b = bArg ?? this.buckets();
    const entry = this.selectedEntry(b);
    if (!entry) {
      pv.innerHTML = `<div class="sf-empty">Выберите письмо слева</div>`;
      return;
    }

    const item = entry.lead;
    const k = itemKey(item);
    const a = item.analysis;
    const email = extractEmailAddress(item.from);
    const acc = this.cb.accountLabel(item.folder);
    const due = this.itemDueLabel(item);
    const fin = classifyFinanceOrRisk(item.subject, a?.summary ?? "", a?.category ?? "");
    const entryMeta = b.allMeta.get(k);
    const isWaiting = this.tab === "waiting" || (this.tab === "all" && Boolean(entryMeta?.isWaiting));
    const isStack = Boolean(entry.stack && entry.items.length > 1);
    const obviousSpam =
      (this.tab === "noise" || (this.tab === "all" && entryMeta?.primary === "noise")) &&
      !isStack &&
      isObviousSpam({
        from: item.from,
        subject: item.subject,
        summary: a?.summary,
        category: a?.category,
      });

    const body = this.bodyCache.get(k);
    const hasHtml =
      Boolean(body?.html) || shouldRenderTextAsHtml(body?.html, body?.text);
    const atts = body?.attachments ?? [];
    const radar = this.radarCache.get(k);
    const replies = buildQuickReplies({
      sender: item.from,
      subject: item.subject,
      isWaiting,
      isFinance: fin.match,
    });
    const snoozeOpts = computeSnoozeOptions(new Date());

    const snoozeMenuHtml = this.snoozeMenuOpen
      ? `<div class="sf-dd-menu">
          ${snoozeOpts
            .map(
              (o) =>
                `<button type="button" class="sf-dd-item" data-sf-snz-opt="${o.id}">${esc(o.label)}</button>`,
            )
            .join("")}
          <div class="sf-dd-sep"></div>
          <label class="sf-dd-date">
            <span>Выбрать дату…</span>
            <input type="date" id="sf-snz-date" min="${toLocalIsoDate(new Date())}" />
          </label>
        </div>`
      : "";

    const moreMenuHtml = this.moreMenuOpen
      ? `<div class="sf-dd-menu sf-dd-right">
          <button type="button" class="sf-dd-item" data-sf-pv="cal">Добавить в календарь</button>
          <button type="button" class="sf-dd-item muted" data-sf-pv="mute">Скрыть автора из ленты</button>
        </div>`
      : "";

    const attsHtml =
      atts.length > 0
        ? `<div class="sf-atts">${atts
            .map(
              (at) =>
                `<button type="button" class="sf-att" data-sf-att-idx="${at.index}" data-sf-att-name="${esc(at.name)}">
                  <span class="sf-att-ico">${ICO_CLIP}</span>
                  <span class="sf-att-name">${esc(at.name)}</span>
                  <span class="sf-att-size">${esc(formatBytesShort(at.size))}</span>
                </button>`,
            )
            .join("")}</div>`
        : "";

    const bodyHtml = !body
      ? `<pre class="sf-pv-body muted">${this.bodyLoading ? "Загружаю текст письма…" : "Текст письма недоступен."}</pre>`
      : this.showHtml && hasHtml
      ? `<iframe class="sf-pv-frame" sandbox="allow-same-origin" title="Содержимое письма"></iframe>`
      : `<pre class="sf-pv-body">${esc(body.text || a?.summary || "В письме нет текстовой части.")}</pre>`;

    const stackListHtml = isStack
      ? `<div class="sf-stack-list">
          <div class="sf-stack-title">Письма в этой стопке (${entry.items.length})</div>
          <ul>${entry.items.map((x) => `<li>${esc(x.subject)}</li>`).join("")}</ul>
        </div>`
      : "";

    const radarItems = radar?.items ?? [];
    const radarHtml =
      !isWaiting && radarItems.length > 0
        ? `<div class="sf-disc">
            <button type="button" class="sf-link-btn" data-sf-toggle-radar>
              <span class="sf-chev">${this.radarOpen ? ICO_CHEV_D : ICO_CHEV_R}</span>
              <span>История переписки с отправителем (${radar?.total ?? radarItems.length})</span>
            </button>
            ${
              this.radarOpen
                ? `<div class="sf-disc-body">${radarItems
                    .slice(0, 5)
                    .map(
                      (r) =>
                        `<button type="button" class="sf-radar-row" data-sf-radar-folder="${esc(r.folder)}" data-sf-radar-uid="${r.uid}">
                          <span class="sf-meta-acc">${esc(shortAccountPrefix(this.cb.accountLabel(r.folder)))}</span>
                          <span class="sf-radar-subj">${esc(r.subject)}</span>
                          <span class="sf-muted">${esc(this.cb.shortTime(r.date))}</span>
                        </button>`,
                    )
                    .join("")}</div>`
                : ""
            }
          </div>`
        : "";

    const draftBox =
      this.draftText !== null
        ? `<div class="sf-draft-box">
            <textarea id="sf-draft-input" rows="3">${esc(this.draftText)}</textarea>
            <div class="sf-draft-acts">
              <button type="button" class="sf-btn sf-pri" data-sf-pv="send-draft">Открыть в ответе</button>
              <button type="button" class="sf-btn sf-ghost" data-sf-pv="clear-draft">Скрыть</button>
            </div>
          </div>`
        : "";

    const repliesHtml = !isStack
      ? `<div class="sf-disc">
          <button type="button" class="sf-link-btn" data-sf-toggle-replies>
            <span class="sf-chev">${this.repliesOpen ? ICO_CHEV_D : ICO_CHEV_R}</span>
            <span>Быстрые ответы (${replies.length})</span>
          </button>
          ${
            this.repliesOpen
              ? `<div class="sf-disc-body">
                  <div class="sf-qreply-row">
                    ${replies
                      .map(
                        (q, i) =>
                          `<button type="button" class="sf-btn${this.draftText === q.draft ? " on" : ""}" data-sf-qreply="${i}">${esc(q.label)}</button>`,
                      )
                      .join("")}
                  </div>
                  ${draftBox}
                </div>`
              : ""
          }
        </div>`
      : "";

    pv.innerHTML = `
      <div class="sf-pv-toolbar">
        <button type="button" class="sf-tb-btn pri" data-sf-pv="reply">
          <span class="sf-b-ico">${ICO_REPLY}</span>
          <span>${isWaiting ? "Напомнить" : "Ответить"}</span>
        </button>
        <button type="button" class="sf-tb-btn" data-sf-pv="done">
          <span class="sf-b-ico">${ICO_CHECK}</span>
          <span>Готово</span>
        </button>
        <div class="sf-dd-wrap">
          <button type="button" class="sf-tb-btn" data-sf-pv="snooze-menu">
            <span class="sf-b-ico">${ICO_CLOCK}</span>
            <span>Отложить</span>
            <span class="sf-b-chev">${ICO_CHEV_D}</span>
          </button>
          ${snoozeMenuHtml}
        </div>
        <span class="sf-tb-sep" aria-hidden="true"></span>
        <button type="button" class="sf-tb-btn danger${obviousSpam ? " emph" : ""}" data-sf-pv="spam">
          <span class="sf-b-ico">${ICO_SPAM}</span>
          <span>${isStack ? "В спам (все)" : "В спам"}</span>
        </button>
        <button type="button" class="sf-tb-btn danger" data-sf-pv="delete">
          <span class="sf-b-ico">${ICO_TRASH}</span>
          <span>${isStack ? `Удалить (${entry.items.length})` : "Удалить"}</span>
        </button>
        <span class="sf-sp"></span>
        <button type="button" class="sf-tb-btn ghost" data-sf-pv="open">В почту</button>
        <div class="sf-dd-wrap">
          <button type="button" class="sf-ico-rect" data-sf-pv="more-menu" aria-label="Ещё действия">${ICO_MORE}</button>
          ${moreMenuHtml}
        </div>
      </div>

      <div class="sf-pv-scroll">
        <div class="sf-pv-head">
          <h2 class="sf-pv-subj">${esc(item.subject)}</h2>
          <div class="sf-pv-meta">
            <strong>${esc(extractSenderName(item.from))}</strong>
            ${email ? `<span class="sf-meta-mono">&lt;${esc(email)}&gt;</span>` : ""}
            <span class="sf-sep">·</span>
            <span>${esc(acc)}</span>
            <span class="sf-sep">·</span>
            <span>${esc(this.cb.shortTime(item.date))}</span>
            ${due ? `<span class="sf-sep">·</span><span class="sf-meta-warn">${esc(due)}</span>` : ""}
          </div>
        </div>

        ${a?.summary ? `<div class="sf-pv-ai"><strong>Суть: </strong>${esc(a.summary)}</div>` : ""}
        ${attsHtml}

        <div class="sf-pv-body-wrap">
          ${
            hasHtml && body
              ? `<div class="sf-html-toggle-row">
                  <button type="button" class="sf-link-accent" data-sf-toggle-html>${
                    this.showHtml ? "Показать обычный текст" : "Показать HTML-версию"
                  }</button>
                </div>`
              : ""
          }
          ${bodyHtml}
        </div>

        ${stackListHtml}
        ${
          radarHtml || repliesHtml
            ? `<div class="sf-discs">${radarHtml}${repliesHtml}</div>`
            : ""
        }
      </div>
    `;

    // Populate sandboxed HTML iframe srcdoc safely if toggled on
    if (this.showHtml && hasHtml && body) {
      const frame = pv.querySelector<HTMLIFrameElement>(".sf-pv-frame");
      if (frame) {
        const rawHtml =
          shouldRenderTextAsHtml(body.html, body.text) && body.text
            ? body.text
            : body.html || "";
        frame.srcdoc = this.cb.onWrapHtml ? this.cb.onWrapHtml(rawHtml) : rawHtml;
      }
    }

    // Bind toolbar handlers
    pv.querySelector("[data-sf-pv='reply']")?.addEventListener("click", () => {
      this.cb.onReply(item, this.draftText ?? undefined);
    });
    pv.querySelector("[data-sf-pv='done']")?.addEventListener("click", () => {
      this.markDone(entry.items, entry.key);
    });
    pv.querySelector("[data-sf-pv='snooze-menu']")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.snoozeMenuOpen = !this.snoozeMenuOpen;
      this.moreMenuOpen = false;
      this.renderPreview();
    });
    pv.querySelector("[data-sf-pv='more-menu']")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.moreMenuOpen = !this.moreMenuOpen;
      this.snoozeMenuOpen = false;
      this.renderPreview();
    });
    pv.querySelector("[data-sf-pv='spam']")?.addEventListener("click", () => {
      this.queueSpam(entry.items, entry.key);
    });
    pv.querySelector("[data-sf-pv='delete']")?.addEventListener("click", () => {
      this.queueDelete(entry.items, entry.key);
    });
    pv.querySelector("[data-sf-pv='open']")?.addEventListener("click", () => {
      this.cb.onOpenInMail(item);
    });
    pv.querySelector("[data-sf-pv='cal']")?.addEventListener("click", () => {
      this.moreMenuOpen = false;
      this.cb.onAddCalendar(item, due);
      this.renderPreview();
    });
    pv.querySelector("[data-sf-pv='mute']")?.addEventListener("click", () => {
      this.moreMenuOpen = false;
      this.muteSender(item, entry.key);
    });

    pv.querySelectorAll<HTMLButtonElement>("[data-sf-snz-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const opt = snoozeOpts.find((o) => o.id === btn.dataset.sfSnzOpt);
        this.snoozeMenuOpen = false;
        if (opt) this.snoozeItems(entry.items, entry.key, opt.iso, opt.time, opt.ts, opt.label);
      });
    });
    pv.querySelector<HTMLInputElement>("#sf-snz-date")?.addEventListener("change", (e) => {
      const iso = (e.target as HTMLInputElement).value;
      if (!iso) return;
      const [y, m, d] = iso.split("-").map(Number);
      const ts = new Date(y, m - 1, d, 9, 0, 0, 0).getTime();
      this.snoozeMenuOpen = false;
      this.snoozeItems(entry.items, entry.key, iso, "09:00", ts, iso);
    });

    pv.querySelector("[data-sf-toggle-html]")?.addEventListener("click", () => {
      this.showHtml = !this.showHtml;
      this.renderPreview();
    });
    pv.querySelector("[data-sf-toggle-radar]")?.addEventListener("click", () => {
      this.radarOpen = !this.radarOpen;
      this.renderPreview();
    });
    pv.querySelector("[data-sf-toggle-replies]")?.addEventListener("click", () => {
      this.repliesOpen = !this.repliesOpen;
      this.renderPreview();
    });

    pv.querySelectorAll<HTMLButtonElement>("[data-sf-att-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.sfAttIdx);
        const name = btn.dataset.sfAttName ?? "файл";
        void this.saveAttachment(item, idx, name);
      });
    });

    pv.querySelectorAll<HTMLButtonElement>("[data-sf-qreply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.sfQreply);
        const q = replies[idx];
        if (!q) return;
        this.draftText = q.draft;
        this.renderPreview();
      });
    });
    pv.querySelector<HTMLTextAreaElement>("#sf-draft-input")?.addEventListener("input", (e) => {
      this.draftText = (e.target as HTMLTextAreaElement).value;
    });
    pv.querySelector("[data-sf-pv='send-draft']")?.addEventListener("click", () => {
      this.cb.onReply(item, this.draftText ?? undefined);
    });
    pv.querySelector("[data-sf-pv='clear-draft']")?.addEventListener("click", () => {
      this.draftText = null;
      this.renderPreview();
    });

    pv.querySelectorAll<HTMLButtonElement>("[data-sf-radar-folder]").forEach((rb) => {
      rb.addEventListener("click", () => {
        const folder = rb.dataset.sfRadarFolder ?? "";
        const uid = Number(rb.dataset.sfRadarUid);
        const hit = this.allItems.find((x) => x.folder === folder && x.uid === uid);
        this.cb.onOpenInMail(
          hit ?? {
            folder,
            uid,
            from: item.from,
            subject: "",
            date: "",
            seen: true,
            flagged: false,
            has_attachments: false,
            thread_key: "",
            analysis: null,
          },
        );
      });
    });
  }

  private async saveAttachment(item: SmartFeedItem, index: number, name: string): Promise<void> {
    try {
      await invoke<string>("save_attachment", {
        folder: item.folder,
        uid: item.uid,
        index,
      });
      this.cb.onToast(`Сохранено: ${name}`);
    } catch (err) {
      this.cb.onToast(`Не удалось сохранить «${name}»: ${String(err)}`);
    }
  }

  private ensurePreviewData(): void {
    const b = this.buckets();
    const entry = this.selectedEntry(b);
    if (!entry) return;
    const item = entry.lead;
    const k = itemKey(item);
    if (!this.bodyCache.has(k) && !this.bodyLoading) {
      this.bodyLoading = true;
      void invoke<BodyPayload>("get_message_body", { folder: item.folder, uid: item.uid })
        .then((res) => {
          this.bodyCache.set(k, res);
          if (this.selectedKey === entry.key) this.renderPreview();
        })
        .catch(() => {
          this.bodyCache.set(k, {
            uid: item.uid,
            text: item.analysis?.summary || "Не удалось загрузить текст письма.",
            from_cache: false,
            truncated: false,
            attachments: [],
          });
          if (this.selectedKey === entry.key) this.renderPreview();
        })
        .finally(() => {
          this.bodyLoading = false;
        });
    }

    const entryMeta = b.allMeta.get(k);
    const isWaiting = this.tab === "waiting" || (this.tab === "all" && Boolean(entryMeta?.isWaiting));
    const email = extractEmailAddress(item.from);
    if (email && !isWaiting && Boolean(item.analysis) && !this.radarCache.has(k)) {
      void invoke<SenderHistoryDto>("get_sender_history", {
        email,
        excludeFolder: item.folder,
        excludeUid: item.uid,
      })
        .then((hist) => {
          this.radarCache.set(k, hist);
          if (this.selectedKey === entry.key) this.renderPreview();
        })
        .catch(() => {
          const fallback = this.allItems
            .filter(
              (x) =>
                itemKey(x) !== k &&
                extractEmailAddress(x.from).toLowerCase() === email.toLowerCase(),
            )
            .slice(0, 5)
            .map((x) => ({
              folder: x.folder,
              uid: x.uid,
              from: x.from,
              subject: x.subject,
              date: x.date,
            }));
          this.radarCache.set(k, { total: fallback.length, items: fallback });
          if (this.selectedKey === entry.key) this.renderPreview();
        });
    }
  }

  private handleRowAction(act: string, key: string): void {
    const b = this.buckets();
    const entry = this.activeEntries(b).find((e) => e.key === key);
    if (!entry) return;
    if (act === "done") {
      this.markDone(entry.items, entry.key);
    } else if (act === "snz") {
      const tom = computeSnoozeOptions(new Date()).find((o) => o.id === "tomorrow");
      if (tom) this.snoozeItems(entry.items, entry.key, tom.iso, tom.time, tom.ts, tom.label);
    } else if (act === "del") {
      this.queueDelete(entry.items, entry.key);
    }
  }

  private showUndo(text: string, revert: () => void, commit?: () => Promise<void>): void {
    this.flushPending();
    const bar = this.root.querySelector<HTMLElement>("#sf-undo");
    const txt = this.root.querySelector<HTMLElement>("#sf-undo-text");
    const timer = window.setTimeout(() => {
      if (this.undoEntry?.commit) {
        const fn = this.undoEntry.commit;
        this.undoEntry = null;
        this.hideUndoBar();
        void fn();
      } else {
        this.undoEntry = null;
        this.hideUndoBar();
      }
    }, UNDO_DELAY_MS);

    this.undoEntry = { text, revert, commit, timer };
    if (bar && txt) {
      txt.textContent = text;
      bar.classList.remove("hidden");
    }
  }

  private hideUndoBar(): void {
    this.root.querySelector<HTMLElement>("#sf-undo")?.classList.add("hidden");
  }

  private triggerUndo(): void {
    if (!this.undoEntry) return;
    const entry = this.undoEntry;
    if (entry.timer !== null) window.clearTimeout(entry.timer);
    this.undoEntry = null;
    this.hideUndoBar();
    entry.revert();
    this.render();
    this.ensurePreviewData();
  }

  private advanceSelection(bBefore: Buckets, key: string): void {
    if (this.selectedKey === key) {
      this.selectedKey = this.nextKeyAfter(bBefore, key);
      this.resetPreviewPanels();
    }
  }

  private markDone(items: SmartFeedItem[], entryKey: string): void {
    const bBefore = this.buckets();
    const keys = items.map(itemKey);
    const prevUnread: SmartFeedItem[] = [];
    const now = Date.now();
    for (const it of items) {
      this.doneLocal[itemKey(it)] = now;
      const isWaitingItem = this.tab === "waiting" || (this.tab === "all" && Boolean(bBefore.allMeta.get(itemKey(it))?.isWaiting));
      if (!it.seen && !isWaitingItem) {
        prevUnread.push(it);
        it.seen = true;
        void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: true }).catch(() => undefined);
      }
    }
    saveJson(DONE_KEY, this.doneLocal);
    this.advanceSelection(bBefore, entryKey);
    this.render();
    this.ensurePreviewData();
    this.showUndo(
      items.length > 1 ? `Отмечено готовым: ${items.length}` : "Отмечено как разобранное",
      () => {
        for (const k of keys) delete this.doneLocal[k];
        saveJson(DONE_KEY, this.doneLocal);
        for (const it of prevUnread) {
          it.seen = false;
          void invoke("set_seen", { folder: it.folder, uid: it.uid, seen: false }).catch(() => undefined);
        }
        this.selectedKey = entryKey;
      },
    );
  }

  private snoozeItems(
    items: SmartFeedItem[],
    entryKey: string,
    iso: string,
    time: string,
    ts: number,
    label: string,
  ): void {
    const bBefore = this.buckets();
    const keys = items.map(itemKey);
    for (const k of keys) this.snoozed[k] = ts;
    saveJson(SNOOZE_KEY, this.snoozed);
    const lead = items[0];
    if (lead) {
      void invoke("add_calendar_event", {
        title: `Вернуться к письму: ${lead.subject}`,
        start: iso,
        end: null,
        time,
        description: `От: ${lead.from}`,
        folder: lead.folder,
        uid: lead.uid,
      }).catch(() => undefined);
    }
    this.advanceSelection(bBefore, entryKey);
    this.render();
    this.ensurePreviewData();
    this.showUndo(`Отложено: ${label}`, () => {
      for (const k of keys) delete this.snoozed[k];
      saveJson(SNOOZE_KEY, this.snoozed);
      this.selectedKey = entryKey;
    });
  }

  private muteSender(item: SmartFeedItem, entryKey: string): void {
    const email = extractEmailAddress(item.from).toLowerCase();
    if (!email) return;
    const bBefore = this.buckets();
    const prev = [...this.mutedSenders];
    if (!this.mutedSenders.includes(email)) {
      this.mutedSenders.push(email);
      saveJson(MUTED_KEY, this.mutedSenders);
    }
    this.advanceSelection(bBefore, entryKey);
    this.render();
    this.ensurePreviewData();
    this.showUndo(`Автор ${email} скрыт из ленты`, () => {
      this.mutedSenders = prev;
      saveJson(MUTED_KEY, this.mutedSenders);
      this.selectedKey = entryKey;
    });
  }

  private queueDelete(items: SmartFeedItem[], entryKey: string): void {
    const bBefore = this.buckets();
    const keys = items.map(itemKey);
    for (const k of keys) this.removedKeys.add(k);
    this.advanceSelection(bBefore, entryKey);
    this.render();
    this.ensurePreviewData();

    const label =
      items.length > 1 ? `Удалено писем: ${items.length}` : "Перемещено в корзину";
    this.showUndo(
      label,
      () => {
        for (const k of keys) this.removedKeys.delete(k);
        this.selectedKey = entryKey;
      },
      async () => {
        try {
          if (items.length === 1) {
            await invoke("delete_message", { folder: items[0].folder, uid: items[0].uid });
          } else {
            const byFolder = new Map<string, number[]>();
            for (const it of items) {
              const arr = byFolder.get(it.folder) ?? [];
              arr.push(it.uid);
              byFolder.set(it.folder, arr);
            }
            for (const [folder, uids] of byFolder.entries()) {
              await invoke("delete_messages", { folder, uids });
            }
          }
          this.allItems = this.allItems.filter((it) => !keys.includes(itemKey(it)));
          this.cb.onMessagesMutated?.();
        } catch (err) {
          for (const k of keys) this.removedKeys.delete(k);
          this.render();
          this.cb.onToast(`Не удалось удалить: ${String(err)}`);
        }
      },
    );
  }

  private queueSpam(items: SmartFeedItem[], entryKey: string): void {
    const bBefore = this.buckets();
    const keys = items.map(itemKey);
    for (const k of keys) this.removedKeys.add(k);
    this.advanceSelection(bBefore, entryKey);
    this.render();
    this.ensurePreviewData();

    const label =
      items.length > 1
        ? `Стопка (${items.length}) отправлена в спам`
        : "Письмо отправлено в спам";
    this.showUndo(
      label,
      () => {
        for (const k of keys) this.removedKeys.delete(k);
        this.selectedKey = entryKey;
      },
      async () => {
        try {
          for (const it of items) {
            await invoke<string>("move_to_spam", {
              folder: it.folder,
              uid: it.uid,
              domain: extractDomain(it.from),
            });
          }
          this.allItems = this.allItems.filter((it) => !keys.includes(itemKey(it)));
          this.cb.onMessagesMutated?.();
        } catch (err) {
          for (const k of keys) this.removedKeys.delete(k);
          this.render();
          this.cb.onToast(`Не удалось перенести в спам: ${String(err)}`);
        }
      },
    );
  }

  private async runBatchAnalyze(): Promise<void> {
    const queue = this.allItems
      .filter((it) => !it.analysis && !this.isSuppressed(it) && this.accountMatches(it.folder))
      .slice(0, 15);
    if (!queue.length) return;
    this.analyzing = true;
    this.analyzeCancel = false;
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < queue.length; i += 1) {
      if (this.analyzeCancel) break;
      const it = queue[i];
      this.analyzeProgress = `Стоп (${i + 1}/${queue.length})`;
      this.renderHeaderControls(this.buckets());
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
    this.render();
    this.cb.onToast(
      fail > 0 ? `Разобрано: ${ok}, с ошибкой: ${fail}` : `Разобрано писем: ${ok}`,
    );
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.isVisible()) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag && ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && this.undoEntry) {
      e.preventDefault();
      this.triggerUndo();
      return;
    }

    if (this.tab === "tasks") return;
    const b = this.buckets();
    const entries = this.activeEntries(b);
    if (!entries.length) return;
    const idx = Math.max(0, entries.findIndex((x) => x.key === this.selectedKey));
    const current = entries[idx];

    if (e.key === "j" || e.key === "J" || e.key === "ArrowDown") {
      if (idx < entries.length - 1) {
        e.preventDefault();
        this.selectedKey = entries[idx + 1].key;
        this.resetPreviewPanels();
        this.render();
        this.ensurePreviewData();
      }
    } else if (e.key === "k" || e.key === "K" || e.key === "ArrowUp") {
      if (idx > 0) {
        e.preventDefault();
        this.selectedKey = entries[idx - 1].key;
        this.resetPreviewPanels();
        this.render();
        this.ensurePreviewData();
      }
    } else if (e.key === "e" || e.key === "E") {
      e.preventDefault();
      this.markDone(current.items, current.key);
    } else if (e.key === "s" || e.key === "S") {
      e.preventDefault();
      const tom = computeSnoozeOptions(new Date()).find((o) => o.id === "tomorrow");
      if (tom) this.snoozeItems(current.items, current.key, tom.iso, tom.time, tom.ts, tom.label);
    } else if (e.key === "Delete") {
      e.preventDefault();
      this.queueDelete(current.items, current.key);
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      this.cb.onReply(current.lead, this.draftText ?? undefined);
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.cb.onOpenInMail(current.lead);
    }
  }
}
