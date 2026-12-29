/** Smart Feed («Умная лента») — AI triage view across all cached INBOXes. */
import { invoke } from "@tauri-apps/api/core";
import { isAutomatedSender, isMarketingNoise } from "./search-helpers";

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

export interface SmartFeedCallbacks {
  onOpenInMail: (item: SmartFeedItem) => void;
  onReply: (item: SmartFeedItem) => void;
  onAddCalendar: (item: SmartFeedItem, label: string) => void;
  onToast: (msg: string) => void;
  onRefreshBadge?: (replyCount: number) => void;
  shortTime: (raw: string) => string;
  accountLabel: (folderKey: string) => string;
}

type FeedTab = "reply" | "dates" | "tasks" | "noise";

const SNOOZE_KEY = "soroka.feedSnoozed.v1";
const DONE_TASKS_KEY = "soroka.feedTasksDone.v1";

function loadMap<T>(key: string): Record<string, T> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function saveMap(key: string, val: Record<string, unknown>): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* ignore */
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function itemKey(item: { folder: string; uid: number }): string {
  return `${item.folder}#${item.uid}`;
}

function snoozeUntilTimestamp(mode: "tomorrow" | "monday" | "week"): number {
  const d = new Date();
  if (mode === "tomorrow") {
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
  } else if (mode === "monday") {
    const day = d.getDay();
    const add = day === 0 ? 1 : 8 - day;
    d.setDate(d.getDate() + add);
    d.setHours(9, 0, 0, 0);
  } else {
    d.setDate(d.getDate() + 7);
    d.setHours(9, 0, 0, 0);
  }
  return d.getTime();
}

export class SmartFeedController {
  private root: HTMLElement;
  private cb: SmartFeedCallbacks;
  private tab: FeedTab = "reply";
  private items: SmartFeedItem[] = [];
  private selectedKey = "";
  private loading = false;
  private snoozed: Record<string, number> = loadMap<number>(SNOOZE_KEY);
  private doneTasks: Record<string, boolean> = loadMap<boolean>(DONE_TASKS_KEY);
  private previewCache = new Map<string, string>();
  private previewLoading = false;

  constructor(root: HTMLElement, cb: SmartFeedCallbacks) {
    this.root = root;
    this.cb = cb;
    this.renderShell();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="sf-head">
        <div class="sf-head-left">
          <h1>Умная лента</h1>
          <span id="sf-digest" class="sf-digest"></span>
        </div>
        <div class="sf-head-right">
          <span id="sf-unanalyzed" class="sf-unanalyzed hidden"></span>
          <button type="button" id="sf-refresh" class="sf-btn">Обновить</button>
        </div>
      </div>
      <div id="sf-tabs" class="sf-tabs" role="tablist"></div>
      <div class="sf-body">
        <div id="sf-list" class="sf-list"></div>
        <aside id="sf-preview" class="sf-preview hidden"></aside>
      </div>
    `;
    this.root.querySelector("#sf-refresh")?.addEventListener("click", () => {
      void this.load();
    });
    this.root.querySelector("#sf-tabs")?.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-sf-tab]");
      if (!btn) return;
      this.tab = (btn.dataset.sfTab as FeedTab) || "reply";
      this.selectedKey = "";
      this.render();
    });
    this.root.querySelector("#sf-list")?.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const actBtn = target.closest<HTMLElement>("[data-sf-act]");
      if (actBtn) {
        e.stopPropagation();
        void this.handleAction(actBtn.dataset.sfAct ?? "", actBtn.dataset.sfKey ?? "", actBtn);
        return;
      }
      const taskOpen = target.closest<HTMLElement>("[data-sf-task-open]");
      if (taskOpen) {
        const found = this.items.find((x) => itemKey(x) === taskOpen.dataset.sfTaskOpen);
        if (found) this.cb.onOpenInMail(found);
        return;
      }
      const card = target.closest<HTMLElement>("[data-sf-key]");
      if (card) {
        this.selectedKey = card.dataset.sfKey ?? "";
        this.render();
        void this.loadPreviewForSelected();
      }
    });
    this.root.querySelector("#sf-list")?.addEventListener("change", (e) => {
      const cbEl = (e.target as HTMLElement).closest<HTMLInputElement>("[data-sf-task]");
      if (!cbEl) return;
      const tk = cbEl.dataset.sfTask ?? "";
      this.doneTasks[tk] = cbEl.checked;
      saveMap(DONE_TASKS_KEY, this.doneTasks);
      this.render();
    });
  }

  private isSnoozed(item: SmartFeedItem): boolean {
    const until = this.snoozed[itemKey(item)];
    if (!until) return false;
    if (Date.now() >= until) {
      delete this.snoozed[itemKey(item)];
      saveMap(SNOOZE_KEY, this.snoozed);
      return false;
    }
    return true;
  }

  private buckets(): {
    reply: SmartFeedItem[];
    dates: SmartFeedItem[];
    tasks: Array<{ key: string; text: string; item: SmartFeedItem; done: boolean }>;
    noise: SmartFeedItem[];
    unanalyzed: number;
  } {
    const reply: SmartFeedItem[] = [];
    const dates: SmartFeedItem[] = [];
    const tasks: Array<{ key: string; text: string; item: SmartFeedItem; done: boolean }> = [];
    const noise: SmartFeedItem[] = [];
    let unanalyzed = 0;

    for (const item of this.items) {
      if (!item.analysis) {
        unanalyzed += 1;
        continue;
      }
      const a = item.analysis;
      const isNoise = isMarketingNoise(item.from, a.category, a.importance, item.subject);
      if (isNoise) {
        if (!item.seen) noise.push(item);
        continue;
      }
      if (this.isSnoozed(item)) continue;

      if (a.dates.length > 0 || (a.due_date && a.due_date.trim().length > 0)) {
        dates.push(item);
      }
      a.tasks.forEach((t, idx) => {
        const clean = t.trim();
        if (!clean) return;
        const tk = `${itemKey(item)}:${idx}`;
        tasks.push({ key: tk, text: clean, item, done: Boolean(this.doneTasks[tk]) });
      });
      if (
        !item.seen &&
        !isAutomatedSender(item.from) &&
        a.importance !== "низкая"
      ) {
        reply.push(item);
      }
    }

    // Sort reply bucket: high importance first
    reply.sort((x, y) => {
      const xi = x.analysis?.importance === "высокая" ? 0 : 1;
      const yi = y.analysis?.importance === "высокая" ? 0 : 1;
      return xi - yi;
    });

    return { reply, dates, tasks, noise, unanalyzed };
  }

  public async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const listEl = this.root.querySelector("#sf-list");
    if (listEl && this.items.length === 0) {
      listEl.innerHTML = '<div class="sf-empty">Загружаю письма и разборы ИИ…</div>';
    }
    try {
      this.items = await invoke<SmartFeedItem[]>("get_smart_feed_items");
    } catch (err) {
      this.cb.onToast(`Умная лента: не удалось загрузить (${String(err)})`);
      this.items = [];
    } finally {
      this.loading = false;
    }
    this.render();
  }

  private async handleAction(act: string, key: string, btn: HTMLElement): Promise<void> {
    if (act === "noise-all") {
      const noiseItems = this.buckets().noise;
      if (noiseItems.length === 0) return;
      btn.setAttribute("disabled", "true");
      let ok = 0;
      for (const it of noiseItems) {
        try {
          await invoke("set_seen", { folder: it.folder, uid: it.uid, seen: true });
          it.seen = true;
          ok += 1;
        } catch {
          /* continue */
        }
      }
      this.cb.onToast(`Помечено прочитанными: ${ok}`);
      this.render();
      return;
    }
    const item = this.items.find((x) => itemKey(x) === key);
    if (!item) return;

    if (act === "open") {
      this.cb.onOpenInMail(item);
    } else if (act === "reply") {
      this.cb.onReply(item);
    } else if (act === "cal") {
      const label = item.analysis?.due_date || item.analysis?.dates?.[0] || "";
      this.cb.onAddCalendar(item, label);
    } else if (act === "done") {
      try {
        await invoke("set_seen", { folder: item.folder, uid: item.uid, seen: true });
        item.seen = true;
        if (this.selectedKey === key) this.selectedKey = "";
        this.cb.onToast("Письмо помечено прочитанным");
        this.render();
      } catch (err) {
        this.cb.onToast(`Не удалось обновить статус: ${String(err)}`);
      }
    } else if (act === "snz-tomorrow" || act === "snz-monday" || act === "snz-week") {
      const mode = act === "snz-tomorrow" ? "tomorrow" : act === "snz-monday" ? "monday" : "week";
      const label = mode === "tomorrow" ? "завтра в 9:00" : mode === "monday" ? "в понедельник в 9:00" : "через неделю";
      this.snoozed[key] = snoozeUntilTimestamp(mode);
      saveMap(SNOOZE_KEY, this.snoozed);
      if (this.selectedKey === key) this.selectedKey = "";
      this.cb.onToast(`Отложено: ${label}`);
      this.render();
    }
  }

  private async loadPreviewForSelected(): Promise<void> {
    if (!this.selectedKey || this.previewCache.has(this.selectedKey)) return;
    const item = this.items.find((x) => itemKey(x) === this.selectedKey);
    if (!item) return;
    this.previewLoading = true;
    this.renderPreview();
    try {
      const res = await invoke<{ text?: string | null; html?: string | null }>("get_message_body", {
        folder: item.folder,
        uid: item.uid,
      });
      const raw = (res.text || "").trim() || (res.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      this.previewCache.set(this.selectedKey, raw.slice(0, 1800) || "(Текст письма пуст)");
    } catch (err) {
      this.previewCache.set(this.selectedKey, `Не удалось загрузить текст письма: ${String(err)}`);
    } finally {
      this.previewLoading = false;
      this.renderPreview();
    }
  }

  private renderPreview(): void {
    const pv = this.root.querySelector<HTMLElement>("#sf-preview");
    if (!pv) return;
    const item = this.items.find((x) => itemKey(x) === this.selectedKey);
    if (!item || this.tab === "tasks") {
      pv.classList.add("hidden");
      return;
    }
    pv.classList.remove("hidden");
    const k = itemKey(item);
    const body = this.previewLoading && !this.previewCache.has(k)
      ? "Загружаю текст письма…"
      : this.previewCache.get(k) ?? "";
    const a = item.analysis;
    pv.innerHTML = `
      <div class="sf-pv-head">
        <div class="sf-pv-subj">${esc(item.subject)}</div>
        <div class="sf-pv-meta">${esc(item.from)} · ${esc(this.cb.accountLabel(item.folder))} · ${esc(this.cb.shortTime(item.date))}</div>
        <div class="sf-pv-acts">
          <button type="button" class="sf-btn sf-pri" data-sf-pv="reply">Ответить</button>
          <button type="button" class="sf-btn" data-sf-pv="open">Открыть в почте</button>
          <button type="button" class="sf-btn" data-sf-pv="done">Прочитано</button>
        </div>
      </div>
      ${a ? `<div class="sf-pv-ai"><strong>Разбор ИИ:</strong> ${esc(a.summary)}</div>` : ""}
      <pre class="sf-pv-body">${esc(body)}</pre>
    `;
    pv.querySelector("[data-sf-pv='reply']")?.addEventListener("click", () => this.cb.onReply(item));
    pv.querySelector("[data-sf-pv='open']")?.addEventListener("click", () => this.cb.onOpenInMail(item));
    pv.querySelector("[data-sf-pv='done']")?.addEventListener("click", () => {
      void this.handleAction("done", k, pv);
    });
  }

  public render(): void {
    const b = this.buckets();
    const openTasks = b.tasks.filter((t) => !t.done).length;
    this.cb.onRefreshBadge?.(b.reply.length);

    const digest = this.root.querySelector("#sf-digest");
    if (digest) {
      digest.textContent = `Требует ответа: ${b.reply.length} · Сроки: ${b.dates.length} · Задачи: ${openTasks} · Рассылки: ${b.noise.length}`;
    }

    const un = this.root.querySelector("#sf-unanalyzed");
    if (un) {
      un.classList.toggle("hidden", b.unanalyzed === 0);
      un.textContent = `Не разобрано ИИ: ${b.unanalyzed}`;
    }

    const tabsEl = this.root.querySelector("#sf-tabs");
    if (tabsEl) {
      const defs: Array<[FeedTab, string, number]> = [
        ["reply", "Требует ответа", b.reply.length],
        ["dates", "Сроки и даты", b.dates.length],
        ["tasks", "Задачи из писем", openTasks],
        ["noise", "Рассылки и шум", b.noise.length],
      ];
      tabsEl.innerHTML = defs
        .map(
          ([id, label, cnt]) =>
            `<button type="button" class="sf-chip${this.tab === id ? " on" : ""}" data-sf-tab="${id}">${label}<span class="sf-cnt">${cnt}</span></button>`,
        )
        .join("");
    }

    const listEl = this.root.querySelector("#sf-list");
    if (!listEl) return;

    if (this.tab === "tasks") {
      if (b.tasks.length === 0) {
        listEl.innerHTML = `<div class="sf-empty">${b.unanalyzed > 0 ? `Задач в разобранных письмах нет (не разобрано: ${b.unanalyzed})` : "Задач из писем пока нет"}</div>`;
      } else {
        listEl.innerHTML = b.tasks
          .map(
            (t) => `<div class="sf-task${t.done ? " done" : ""}">
              <input type="checkbox" data-sf-task="${esc(t.key)}"${t.done ? " checked" : ""} />
              <div class="sf-task-body" data-sf-task-open="${esc(itemKey(t.item))}" title="Открыть письмо">
                <div class="sf-task-text">${esc(t.text)}</div>
                <div class="sf-task-meta">${esc(t.item.from)} · ${esc(t.item.subject)}</div>
              </div>
            </div>`,
          )
          .join("");
      }
      this.renderPreview();
      return;
    }

    const list = this.tab === "reply" ? b.reply : this.tab === "dates" ? b.dates : b.noise;
    if (list.length === 0) {
      const msg =
        b.unanalyzed > 0
          ? `В этой вкладке пусто. Ещё не разобрано ИИ: ${b.unanalyzed} писем.`
          : this.tab === "noise"
          ? "Реклама и рассылки разобраны."
          : "Всё разобрано.";
      listEl.innerHTML = `<div class="sf-empty">${msg}</div>`;
      this.renderPreview();
      return;
    }

    let html = "";
    if (this.tab === "noise") {
      html += `<div class="sf-noise-bar"><span>Банковские выписки, чеки и уведомления безопасности исключены из этого списка.</span><button type="button" class="sf-btn" data-sf-act="noise-all">Пометить все прочитанными (${list.length})</button></div>`;
    }

    html += list
      .map((it) => {
        const k = itemKey(it);
        const a = it.analysis;
        const sel = this.selectedKey === k;
        const imp = a?.importance === "высокая";
        const due = a?.due_date || a?.dates?.[0] || "";
        return `<div class="sf-card${sel ? " selected" : ""}" data-sf-key="${esc(k)}">
          <div class="sf-c-top">
            <span class="sf-c-from">${esc(it.from)}</span>
            <span class="sf-c-acc">${esc(this.cb.accountLabel(it.folder))}</span>
            ${imp ? '<span class="sf-imp" title="ИИ: высокая важность">!</span>' : ""}
            <span class="sf-sp"></span>
            <span class="sf-c-date">${esc(a?.category || "")}${a?.category ? " · " : ""}${esc(this.cb.shortTime(it.date))}</span>
          </div>
          <div class="sf-c-subj">${esc(it.subject)}</div>
          ${a?.summary ? `<div class="sf-c-sum">${esc(a.summary)}</div>` : ""}
          <div class="sf-c-acts">
            ${this.tab === "dates" && due ? `<span class="sf-due">${esc(due)}</span>` : ""}
            ${this.tab !== "noise" ? `<button type="button" class="sf-btn" data-sf-act="reply" data-sf-key="${esc(k)}">Ответить</button>` : ""}
            ${this.tab === "dates" ? `<button type="button" class="sf-btn" data-sf-act="cal" data-sf-key="${esc(k)}">В календарь</button>` : ""}
            ${this.tab !== "noise" ? `<button type="button" class="sf-btn" data-sf-act="snz-tomorrow" data-sf-key="${esc(k)}" title="Отложить до завтра 9:00">Завтра</button>` : ""}
            <button type="button" class="sf-btn" data-sf-act="done" data-sf-key="${esc(k)}">Прочитано</button>
            <button type="button" class="sf-btn sf-ghost" data-sf-act="open" data-sf-key="${esc(k)}">В почту</button>
          </div>
        </div>`;
      })
      .join("");

    listEl.innerHTML = html;
    this.renderPreview();
  }
}
