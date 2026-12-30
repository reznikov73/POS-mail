/**
 * Контроллер отдельного окна чтения письма (msg-reader).
 * Изолирует панель действий, навигацию, перемещение и сохранение геометрии
 * от основного файла main.ts.
 */
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  READER_GEOM_MIN,
  READER_GEOM_STORAGE_KEY,
  buildReaderActionPayload,
  computeNeighborIndex,
  findTargetFolderKey,
  formatLinesRu,
  formatReaderPosition,
  formatReaderTitle,
  getMoveTargetFolders,
  parseReaderPayload,
  physicalToLogicalGeom,
  removeMessageAndPickNext,
  sanitizeReaderGeom,
  shouldUseDarkPaper,
  type ReaderActionPayload,
  type ReaderPayload,
} from "./reader-state.ts";

export interface ReaderMessageHeader {
  uid: number;
  seq: number;
  from: string;
  subject: string;
  date: string;
  seen: boolean;
  flagged: boolean;
  has_attachments?: boolean;
  to?: string;
  cc?: string;
  msg_id?: string;
  thread_key?: string;
}

export interface ReaderFolderInfo {
  name: string;
  delimiter?: string | null;
  is_drafts?: boolean;
}

export interface ReaderAccountView {
  id: string;
  email: string;
}

export interface ReaderFolderCache {
  messages: ReaderMessageHeader[];
  total: number;
  unseen: number;
}

export interface ReaderWindowDeps {
  getActiveAccountId: () => string;
  setActiveAccountId: (id: string) => void;
  getCurrentFolder: () => string;
  setCurrentFolder: (folder: string) => void;
  getCurrentMessage: () => ReaderMessageHeader | null;
  setCurrentMessage: (m: ReaderMessageHeader | null) => void;
  getCurrentBodyHtml: () => string | null;
  getCurrentAttachmentsCount: () => number;
  clearRecipientsCache: () => void;
  initWindowDrag: (win: ReturnType<typeof getCurrentWindow>) => void;
  addResizeHandles: (
    win: ReturnType<typeof getCurrentWindow>,
    minW?: number,
    minH?: number,
  ) => void;
  syncWindowMaxIcon: (win: ReturnType<typeof getCurrentWindow>) => void;
  syncOpaqueClass: () => void;
  loadSettings: () => Promise<void>;
  applyThemeFromStorage: () => void;
  initToastAction: () => void;
  openReadingFocusFallback: () => void;
  showToast: (msg: string) => void;
  messageTime: (m: ReaderMessageHeader) => number;
  fullDate: (date: string) => string;
  folderDisplay: (name: string) => string;
  splitFolderKey: (key: string) => { accountId: string; name: string };
  isSpamFolder: (name: string) => boolean;
  extractAddress: (from: string) => string;
  prefixedSubject: (subject: string, prefix: string) => string;
  quotedOriginal: () => string;
  renderSender: (from: string) => void;
  ensureRecipients: (m: ReaderMessageHeader) => Promise<void>;
  loadBody: (uid: number) => Promise<void>;
  wrapHtml: (html: string, showImages: boolean, darkPaper?: boolean) => string;
  hideTranslation: () => void;
  translateCurrent: () => Promise<void>;
  requestAnalysis: (m: ReaderMessageHeader) => Promise<void>;
  clearAnalysisCard: () => void;
  loadCachedAnalysis: (folder: string, uid: number) => Promise<void>;
  addCurrentSenderToBook: () => Promise<void>;
  formatFilesCount: (n: number) => string;
}

interface ReaderToolbarHandle {
  updateNav: (index: number, total: number) => void;
  updateMoveFolders: (
    folders: readonly ReaderFolderInfo[],
    accountId: string,
    currentFolder: string,
  ) => void;
  updateSeenState: (seen: boolean) => void;
  updateSpamState: (isSpam: boolean) => void;
  updateImagesState: (showButton: boolean) => void;
  updateAttachmentsState: (count: number) => void;
  updatePaperLabel: (darkPaper: boolean) => void;
  setDraftBusy: (busy: boolean) => void;
  closeMenu: () => boolean;
}

const ICONS = {
  prev: `<path d="m15 18-6-6 6-6"/>`,
  next: `<path d="m9 18 6-6-6-6"/>`,
  reply: `<path d="M9 14 4 9l5-5"/><path d="M4 9h9a6 6 0 0 1 6 6v2"/>`,
  replyAll: `<path d="m7 14-5-5 5-5"/><path d="m12 14-5-5 5-5"/><path d="M12 9h5a5 5 0 0 1 5 5v2"/>`,
  forward: `<path d="m15 14 5-5-5-5"/><path d="M20 9h-9a6 6 0 0 0-6 6v2"/>`,
  ai: `<path d="m12 3-1.9 5.8L4.3 10.7l5.8 1.9L12 18.4l1.9-5.8 5.8-1.9-5.8-1.9Z"/>`,
  draft: `<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>`,
  unread: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>`,
  read: `<path d="M3 9.5 12 4l9 5.5V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5Z"/><path d="m3 9.5 9 6 9-6"/>`,
  spam: `<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6l-8-3Z"/><path d="M12 8v4M12 16h.01"/>`,
  trash: `<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>`,
  clip: `<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>`,
  image: `<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/>`,
  more: `<circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/>`,
} as const;

function iconSvg(inner: string, filled = false): string {
  if (filled) {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${inner}</svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

function createToolbarButton(
  label: string,
  title: string,
  onClick: () => void,
  opts?: { cls?: string; id?: string; icon?: string },
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  if (opts?.id) b.id = opts.id;
  b.title = title;
  if (opts?.cls) b.className = opts.cls;
  if (opts?.icon) {
    b.innerHTML = iconSvg(opts.icon);
    if (label) {
      const span = document.createElement("span");
      span.textContent = label;
      b.append(span);
    }
  } else {
    b.textContent = label;
  }
  b.addEventListener("click", onClick);
  return b;
}

function createToolbarSep(): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = "ra-sep";
  s.setAttribute("aria-hidden", "true");
  return s;
}

/** Окно чтения у нас одно: переиспользуем его вместо нового процесса на каждое письмо (TASK-094). */
let readerWindowRef: WebviewWindow | null = null;

function readSavedReaderGeom() {
  try {
    const raw = JSON.parse(localStorage.getItem(READER_GEOM_STORAGE_KEY) ?? "null") as unknown;
    return sanitizeReaderGeom(raw, READER_GEOM_MIN.w, READER_GEOM_MIN.h);
  } catch {
    return sanitizeReaderGeom(null, READER_GEOM_MIN.w, READER_GEOM_MIN.h);
  }
}

export function openMessageWindow(
  m: ReaderMessageHeader,
  deps: Pick<
    ReaderWindowDeps,
    "getActiveAccountId" | "getCurrentFolder" | "showToast" | "openReadingFocusFallback"
  >,
): void {
  const payload: ReaderPayload = {
    account: deps.getActiveAccountId(),
    folder: deps.getCurrentFolder(),
    uid: m.uid,
    subject: m.subject,
    from: m.from,
    date: m.date,
  };

  if (readerWindowRef) {
    void readerWindowRef.unminimize().catch(() => {});
    void readerWindowRef.setFocus().catch(() => {});
    void emitTo("msg-reader", "reader-show", payload).catch(() => {});
    return;
  }

  const url = `index.html?reader=1&d=${encodeURIComponent(JSON.stringify(payload))}`;
  const geom = readSavedReaderGeom();

  try {
    const w = new WebviewWindow("msg-reader", {
      url,
      title: formatReaderTitle(m.subject),
      width: geom.w,
      height: geom.h,
      minWidth: READER_GEOM_MIN.w,
      minHeight: READER_GEOM_MIN.h,
      // TASK-100: без системной рамки и без системного ресайза — размер меняем сами.
      resizable: false,
      decorations: false,
      shadow: true,
    });
    readerWindowRef = w;
    void w.once("tauri://destroyed", () => {
      readerWindowRef = null;
    });
    void w.once("tauri://error", (e) => {
      readerWindowRef = null;
      deps.showToast(`Не удалось открыть окно: ${String(e.payload)}`);
      deps.openReadingFocusFallback();
    });
  } catch (err) {
    void emitTo("msg-reader", "reader-show", payload).catch(() => {
      deps.showToast(`Не удалось открыть окно: ${String(err)}`);
      deps.openReadingFocusFallback();
    });
  }
}

function initReaderWindowChrome(deps: ReaderWindowDeps): void {
  const win = getCurrentWindow();
  deps.initWindowDrag(win);
  deps.addResizeHandles(win, READER_GEOM_MIN.w, READER_GEOM_MIN.h);
  deps.syncWindowMaxIcon(win);
  document.getElementById("win-min")?.addEventListener("click", () => void win.minimize());
  document.getElementById("win-max")?.addEventListener("click", () => void win.toggleMaximize());
  document.getElementById("win-close")?.addEventListener("click", () => void win.close());
  document.getElementById("titlebar")?.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    void win.toggleMaximize();
  });
}

function initReaderGeometry(): void {
  const win = getCurrentWindow();
  let timer: number | undefined;
  const save = async (): Promise<void> => {
    try {
      const [size, scale] = await Promise.all([win.innerSize(), win.scaleFactor()]);
      const geom = physicalToLogicalGeom(
        size.width,
        size.height,
        scale,
        READER_GEOM_MIN.w,
        READER_GEOM_MIN.h,
      );
      localStorage.setItem(READER_GEOM_STORAGE_KEY, JSON.stringify(geom));
    } catch {
      /* размер не сохранился */
    }
  };
  void win.onResized(() => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      void save();
    }, 180);
  });
}

function bindQuoteToggle(): void {
  document.getElementById("quote-toggle")?.addEventListener("click", () => {
    const quote = document.getElementById("quote-text");
    const toggle = document.getElementById("quote-toggle");
    if (!quote || !toggle) return;
    const hidden = quote.classList.toggle("hidden");
    const lines = Number(toggle.dataset.lines ?? "0");
    toggle.textContent = hidden ? `Показать цитату · ${formatLinesRu(lines)}` : "Скрыть цитату";
  });
}

function hasExternalImages(html: string | null): boolean {
  return Boolean(html && /<img[^>]*\ssrc=/i.test(html));
}

function buildReaderToolbar(
  detailsEl: HTMLElement,
  deps: ReaderWindowDeps,
  handlers: {
    onNav: (delta: number) => void;
    onReply: () => void;
    onReplyAll: () => void;
    onForward: () => void;
    onAnalyze: () => void;
    onDraftReply: () => void;
    onShowImages: () => void;
    onJumpAttachments: () => void;
    onMoveToFolder: (target: string, toastText: string) => void;
    onToggleSeen: () => void;
    onRestoreSpam: () => void;
    onMoveKind: (kind: "trash" | "spam") => void;
    onTranslate: () => void;
    onAddContact: () => void;
    onTogglePaper: () => void;
    onSaveEml: () => void;
  },
): ReaderToolbarHandle {
  const existing = document.getElementById("reader-actions");
  if (existing) existing.remove();

  const bar = document.createElement("div");
  bar.id = "reader-actions";
  bar.className = "reader-actions";

  // Навигация по списку писем со счётчиком
  const navGroup = document.createElement("div");
  navGroup.className = "ra-group ra-nav-group";
  const prevBtn = createToolbarButton("", "Предыдущее письмо (Alt+↑)", () => handlers.onNav(-1), {
    id: "reader-prev",
    cls: "reader-nav",
    icon: ICONS.prev,
  });
  const posEl = document.createElement("span");
  posEl.id = "reader-pos";
  posEl.className = "ra-pos hidden";
  const nextBtn = createToolbarButton("", "Следующее письмо (Alt+↓)", () => handlers.onNav(1), {
    id: "reader-next",
    cls: "reader-nav",
    icon: ICONS.next,
  });
  navGroup.append(prevBtn, posEl, nextBtn);

  // Основные действия ответа
  const replyGroup = document.createElement("div");
  replyGroup.className = "ra-group";
  replyGroup.append(
    createToolbarButton("Ответить", "Ответить", handlers.onReply, {
      cls: "primary",
      icon: ICONS.reply,
    }),
    createToolbarButton("Всем", "Ответить всем", handlers.onReplyAll, {
      icon: ICONS.replyAll,
    }),
    createToolbarButton("Переслать", "Переслать", handlers.onForward, {
      icon: ICONS.forward,
    }),
  );

  // ИИ и контекстные кнопки
  const toolsGroup = document.createElement("div");
  toolsGroup.className = "ra-group";
  const aiBtn = createToolbarButton("Разбор", "ИИ-разбор письма", handlers.onAnalyze, {
    id: "reader-ai-btn",
    icon: ICONS.ai,
  });
  const draftBtn = createToolbarButton("Черновик", "ИИ подготовит черновик ответа", handlers.onDraftReply, {
    id: "reader-draft-btn",
    icon: ICONS.draft,
  });
  const showImagesBtn = createToolbarButton("Картинки", "Показать внешние картинки", handlers.onShowImages, {
    id: "reader-images-btn",
    cls: "ra-accent hidden",
    icon: ICONS.image,
  });
  const notSpamBtn = createToolbarButton("Не спам", "Вернуть письмо во «Входящие»", handlers.onRestoreSpam, {
    id: "reader-notspam-btn",
    cls: "hidden",
  });
  const attachJumpBtn = createToolbarButton("", "Перейти к вложениям", handlers.onJumpAttachments, {
    id: "reader-attach-jump",
    cls: "hidden",
    icon: ICONS.clip,
  });
  const attachJumpText = document.createElement("span");
  attachJumpBtn.append(attachJumpText);
  toolsGroup.append(aiBtn, draftBtn, showImagesBtn, notSpamBtn, attachJumpBtn);

  // Организация и удаление
  const manageGroup = document.createElement("div");
  manageGroup.className = "ra-group";
  const pick = document.createElement("select");
  pick.id = "reader-move-select";
  pick.title = "Перенести в папку";
  pick.addEventListener("change", () => {
    const target = pick.value;
    pick.value = "";
    if (!target) return;
    handlers.onMoveToFolder(target, "Письмо перенесено");
  });

  const seenBtn = createToolbarButton("Непрочитано", "Пометить непрочитанным", handlers.onToggleSeen, {
    id: "reader-seen-btn",
    icon: ICONS.unread,
  });
  const spamBtn = createToolbarButton("Спам", "В спам", () => handlers.onMoveKind("spam"), {
    id: "reader-spam-btn",
    cls: "ra-danger",
    icon: ICONS.spam,
  });
  const trashBtn = createToolbarButton("В корзину", "Удалить в корзину", () => handlers.onMoveKind("trash"), {
    cls: "ra-danger",
    icon: ICONS.trash,
  });

  manageGroup.append(pick, seenBtn, spamBtn, trashBtn);

  // Правое меню второстепенных действий («⋯»)
  const rightGroup = document.createElement("div");
  rightGroup.className = "ra-right";
  const moreWrap = document.createElement("div");
  moreWrap.id = "reader-more-wrap";
  moreWrap.className = "msg-more-wrap";
  const moreBtn = document.createElement("button");
  moreBtn.id = "reader-more-btn";
  moreBtn.type = "button";
  moreBtn.className = "msg-more-btn ra-more-btn";
  moreBtn.title = "Ещё действия";
  moreBtn.setAttribute("aria-haspopup", "menu");
  moreBtn.innerHTML = iconSvg(ICONS.more, true);

  const moreMenu = document.createElement("div");
  moreMenu.id = "reader-more";
  moreMenu.className = "msg-more hidden";
  moreMenu.setAttribute("role", "menu");

  const paperBtn = createToolbarButton("Светлый фон письма", "Переключить фон HTML-письма", () => {
    moreMenu.classList.add("hidden");
    handlers.onTogglePaper();
  });

  moreMenu.append(
    createToolbarButton("Перевести письмо", "Перевести письмо на русский через ИИ", () => {
      moreMenu.classList.add("hidden");
      handlers.onTranslate();
    }),
    createToolbarButton("+ В адресную книгу", "Добавить отправителя в контакты", () => {
      moreMenu.classList.add("hidden");
      handlers.onAddContact();
    }),
    paperBtn,
    createToolbarButton("Печать письма", "Печать письма", () => {
      moreMenu.classList.add("hidden");
      window.print();
    }),
    createToolbarButton("Скачать .eml", "Сохранить письмо как .eml в «Загрузки»", () => {
      moreMenu.classList.add("hidden");
      handlers.onSaveEml();
    }),
  );

  const positionMoreMenu = (): void => {
    if (moreMenu.classList.contains("hidden")) return;
    const btnRect = moreBtn.getBoundingClientRect();
    const menuRect = moreMenu.getBoundingClientRect();
    const menuW = Math.max(menuRect.width, 196);
    const menuH = menuRect.height;
    const pad = 8;
    const gap = 5;

    let left = btnRect.right - menuW;
    if (left < pad) left = btnRect.left;
    if (left + menuW > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - pad - menuW);
    }

    let top = btnRect.bottom + gap;
    if (top + menuH > window.innerHeight - pad && btnRect.top - gap - menuH >= pad) {
      top = btnRect.top - gap - menuH;
    }
    top = Math.max(pad, Math.min(top, window.innerHeight - pad - menuH));

    moreMenu.style.left = `${Math.round(left)}px`;
    moreMenu.style.top = `${Math.round(top)}px`;
    moreMenu.style.right = "auto";
  };

  moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = moreMenu.classList.contains("hidden");
    moreMenu.classList.toggle("hidden", !willOpen);
    if (willOpen) positionMoreMenu();
  });
  document.addEventListener("click", (e) => {
    if (!moreWrap.contains(e.target as Node)) moreMenu.classList.add("hidden");
  });
  window.addEventListener("resize", () => moreMenu.classList.add("hidden"));
  bar.addEventListener("scroll", () => moreMenu.classList.add("hidden"), { passive: true });

  moreWrap.append(moreBtn, moreMenu);
  rightGroup.append(moreWrap);
  bar.append(
    navGroup,
    createToolbarSep(),
    replyGroup,
    createToolbarSep(),
    toolsGroup,
    createToolbarSep(),
    manageGroup,
    rightGroup,
  );
  detailsEl.before(bar);

  const resolveLabel = (key: string): string => deps.folderDisplay(deps.splitFolderKey(key).name);

  return {
    updateNav(index: number, total: number): void {
      const text = formatReaderPosition(index, total);
      posEl.textContent = text;
      posEl.classList.toggle("hidden", !text);
      prevBtn.disabled = total === 0 || index <= 0;
      nextBtn.disabled = total === 0 || index < 0 || index >= total - 1;
    },
    updateMoveFolders(
      folders: readonly ReaderFolderInfo[],
      accountId: string,
      currentFolder: string,
    ): void {
      pick.innerHTML = "";
      const opt0 = document.createElement("option");
      opt0.value = "";
      opt0.textContent = "В папку…";
      pick.append(opt0);
      const options = getMoveTargetFolders(folders, accountId, currentFolder, resolveLabel);
      for (const opt of options) {
        const o = document.createElement("option");
        o.value = opt.key;
        o.textContent = opt.label;
        pick.append(o);
      }
      pick.disabled = options.length === 0;
    },
    updateSeenState(seen: boolean): void {
      seenBtn.innerHTML = iconSvg(seen ? ICONS.unread : ICONS.read);
      const label = document.createElement("span");
      label.textContent = seen ? "Непрочитано" : "Прочитано";
      seenBtn.append(label);
      seenBtn.title = seen ? "Пометить непрочитанным" : "Пометить прочитанным";
      seenBtn.classList.toggle("is-unread", !seen);
      seenBtn.setAttribute("aria-pressed", String(!seen));
    },
    updateSpamState(isSpam: boolean): void {
      notSpamBtn.classList.toggle("hidden", !isSpam);
      spamBtn.classList.toggle("hidden", isSpam);
    },
    updateImagesState(showButton: boolean): void {
      showImagesBtn.classList.toggle("hidden", !showButton);
    },
    updateAttachmentsState(count: number): void {
      attachJumpBtn.classList.toggle("hidden", count === 0);
      if (count > 0) attachJumpText.textContent = deps.formatFilesCount(count);
    },
    updatePaperLabel(darkPaper: boolean): void {
      paperBtn.textContent = darkPaper ? "Светлый фон письма" : "Тёмный фон письма";
    },
    setDraftBusy(busy: boolean): void {
      draftBtn.disabled = busy;
      draftBtn.innerHTML = iconSvg(ICONS.draft);
      const span = document.createElement("span");
      span.textContent = busy ? "Пишу…" : "Черновик";
      draftBtn.append(span);
    },
    closeMenu(): boolean {
      if (moreMenu.classList.contains("hidden")) return false;
      moreMenu.classList.add("hidden");
      return true;
    },
  };
}

export async function initReaderWindow(deps: ReaderWindowDeps): Promise<void> {
  document.body.classList.add("reader-window", "reading-focus");
  // Явно скрываем боковые панели главного окна ещё до применения любых стилей раскладки.
  document.getElementById("folder-tree")?.classList.add("hidden");
  document.getElementById("message-list")?.classList.add("hidden");
  document.getElementById("status-bar")?.classList.add("hidden");
  document.querySelector(".msg-title.pane-drag")?.classList.remove("pane-drag");
  // В отдельном окне своя верхняя панель действий (#reader-actions); дублирующая панель главного окна здесь не нужна.
  document.querySelector("#message-view .msg-actions")?.remove();

  initReaderWindowChrome(deps);
  deps.initToastAction();
  bindQuoteToggle();
  void deps.loadSettings().then(() => deps.syncOpaqueClass());

  const messageEmpty = document.getElementById("message-empty");
  const p = parseReaderPayload(location.search);
  if (!p) {
    if (messageEmpty) messageEmpty.textContent = "Письмо не передано — закройте окно и откройте его из списка.";
    return;
  }

  deps.setCurrentFolder(p.folder);
  deps.setActiveAccountId(p.account);

  const bodyFrame = document.getElementById("body-frame") as HTMLIFrameElement | null;
  const dSubject = document.getElementById("d-subject");
  const dDate = document.getElementById("d-date");
  const detailsEl = document.getElementById("message-details");
  const attachListEl = document.getElementById("body-attachments");

  let imagesShown = false;
  let paperOverride: "auto" | "light" | "dark" = "auto";
  let toolbar: ReaderToolbarHandle | null = null;

  const effectiveDarkPaper = (html: string): boolean => {
    const isDarkTheme = document.documentElement.dataset.theme !== "light";
    if (paperOverride === "dark") return true;
    if (paperOverride === "light") return false;
    return shouldUseDarkPaper(html, isDarkTheme);
  };

  const applyFrameHtml = (): void => {
    const html = deps.getCurrentBodyHtml();
    if (!html || !bodyFrame) return;
    const darkPaper = effectiveDarkPaper(html);
    bodyFrame.srcdoc = deps.wrapHtml(html, imagesShown, darkPaper);
    toolbar?.updatePaperLabel(darkPaper);
  };

  window.addEventListener("storage", (e) => {
    if (e.key === "soroka.theme" || e.key === null) {
      deps.applyThemeFromStorage();
      applyFrameHtml();
    }
  });

  let readerFolders: ReaderFolderInfo[] = [];
  let readerAccounts: ReaderAccountView[] = [];
  let readerList: ReaderMessageHeader[] = [];
  let readerIndex = -1;

  const loadFolderList = async (folder: string): Promise<ReaderMessageHeader[]> => {
    try {
      const cache = await invoke<ReaderFolderCache>("load_folder", { folder });
      return cache.messages.slice().sort((a, b) => deps.messageTime(b) - deps.messageTime(a));
    } catch {
      return [];
    }
  };

  try {
    readerFolders = await invoke<ReaderFolderInfo[]>("get_folders");
  } catch {
    readerFolders = [];
  }
  try {
    readerAccounts = await invoke<ReaderAccountView[]>("get_accounts");
  } catch {
    readerAccounts = [];
  }
  readerList = await loadFolderList(p.folder);
  readerIndex = readerList.findIndex((m) => m.uid === p.uid);

  const showMessage = async (m: ReaderMessageHeader): Promise<void> => {
    imagesShown = false;
    paperOverride = "auto";
    deps.setCurrentMessage(m);
    deps.hideTranslation();
    deps.clearAnalysisCard();
    readerIndex = readerList.findIndex((x) => x.uid === m.uid);
    deps.renderSender(m.from);
    if (dSubject) dSubject.textContent = m.subject;
    if (dDate) dDate.textContent = deps.fullDate(m.date);
    const title = formatReaderTitle(m.subject);
    document.title = title;
    const barName = document.querySelector<HTMLElement>("#titlebar .appname");
    if (barName) {
      barName.textContent = title;
      barName.title = title;
    }
    detailsEl?.classList.remove("hidden");
    messageEmpty?.classList.add("hidden");
    if (detailsEl) detailsEl.scrollTop = 0;
    toolbar?.updateNav(readerIndex, readerList.length);
    toolbar?.updateSeenState(m.seen);
    toolbar?.updateSpamState(deps.isSpamFolder(deps.splitFolderKey(deps.getCurrentFolder()).name));
    toolbar?.updateImagesState(false);
    toolbar?.updateAttachmentsState(0);
    void deps.ensureRecipients(m);
    void deps.loadCachedAnalysis(deps.getCurrentFolder(), m.uid);
    await deps.loadBody(m.uid);
    const html = deps.getCurrentBodyHtml();
    if (html) {
      toolbar?.updateImagesState(hasExternalImages(html));
      toolbar?.updatePaperLabel(effectiveDarkPaper(html));
    }
    toolbar?.updateAttachmentsState(deps.getCurrentAttachmentsCount());
    // loadBody автоматически помечает непрочитанное письмо прочитанным.
    toolbar?.updateSeenState(deps.getCurrentMessage()?.seen ?? m.seen);
  };

  const navigate = async (delta: number): Promise<void> => {
    const nextIdx = computeNeighborIndex(readerList.length, readerIndex, delta);
    if (nextIdx === null) return;
    await showMessage(readerList[nextIdx]);
  };

  const notifyMainMailChanged = (): void => {
    void emitTo("main", "mail-changed").catch(() => {});
  };

  const moveCurrentToFolder = async (target: string, toastText: string): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    try {
      await invoke("move_messages", {
        folder: deps.getCurrentFolder(),
        uids: [cur.uid],
        target,
      });
      deps.showToast(toastText);
      notifyMainMailChanged();
      const picked = removeMessageAndPickNext(readerList, cur.uid, readerIndex);
      readerList = picked.list;
      if (!picked.next) {
        await getCurrentWindow().close();
        return;
      }
      await showMessage(picked.next);
    } catch (err) {
      deps.showToast(`Не получилось: ${String(err)}`);
    }
  };

  const resolveLabel = (key: string): string => deps.folderDisplay(deps.splitFolderKey(key).name);

  const moveKind = async (kind: "trash" | "spam"): Promise<void> => {
    const patterns =
      kind === "trash"
        ? ["удал", "корзин", "trash", "deleted"]
        : ["спам", "junk", "spam"];
    const target = findTargetFolderKey(
      readerFolders,
      deps.getActiveAccountId(),
      patterns,
      resolveLabel,
    );
    if (!target) {
      deps.showToast(kind === "trash" ? "Папка «Удалённые» не найдена" : "Папка «Спам» не найдена");
      return;
    }
    await moveCurrentToFolder(target, kind === "trash" ? "Письмо в корзине" : "Письмо в спаме");
  };

  const restoreFromSpam = async (): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    try {
      await invoke("restore_from_spam", { folder: deps.getCurrentFolder(), uid: cur.uid });
      deps.showToast("Письмо вернулось во «Входящие»");
      notifyMainMailChanged();
      const picked = removeMessageAndPickNext(readerList, cur.uid, readerIndex);
      readerList = picked.list;
      if (!picked.next) {
        await getCurrentWindow().close();
        return;
      }
      await showMessage(picked.next);
    } catch (err) {
      deps.showToast(`Не удалось вернуть письмо: ${String(err)}`);
    }
  };

  const toggleSeen = async (): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    const nextSeen = !cur.seen;
    try {
      await invoke("mark_messages_seen", {
        folder: deps.getCurrentFolder(),
        uids: [cur.uid],
        seen: nextSeen,
      });
      cur.seen = nextSeen;
      toolbar?.updateSeenState(nextSeen);
      notifyMainMailChanged();
      deps.showToast(nextSeen ? "Помечено прочитанным" : "Помечено непрочитанным");
    } catch (err) {
      deps.showToast(`Не получилось: ${String(err)}`);
    }
  };

  const saveEml = async (): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    try {
      const path = await invoke<string>("save_message_eml", {
        folder: deps.getCurrentFolder(),
        uid: cur.uid,
        subject: cur.subject,
      });
      deps.showToast(`Сохранено: ${path}`);
    } catch (err) {
      deps.showToast(`Не удалось сохранить: ${String(err)}`);
    }
  };

  const dispatchCompose = (kind: "reply" | "forward", override?: { body: string; aiDraft?: boolean }): void => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    const payload: ReaderActionPayload = buildReaderActionPayload({
      kind,
      account: deps.getActiveAccountId(),
      folder: deps.getCurrentFolder(),
      uid: cur.uid,
      to: kind === "reply" ? deps.extractAddress(cur.from) : "",
      actionSubject: deps.prefixedSubject(cur.subject, kind === "reply" ? "Re" : "Fwd"),
      body: override?.body ?? deps.quotedOriginal(),
      origSubject: cur.subject,
      origFrom: cur.from,
      aiDraft: override?.aiDraft,
    });
    void emitTo("main", "reader-action", payload).finally(() => {
      void getCurrentWindow().close();
    });
  };

  const dispatchReplyAll = async (): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    const accId = deps.getActiveAccountId();
    const self = (readerAccounts.find((a) => a.id === accId)?.email ?? "").toLowerCase();
    const list: string[] = [];
    const push = (addr: string): void => {
      const e = addr.trim().toLowerCase();
      if (!e.includes("@") || e === self || list.includes(e)) return;
      list.push(e);
    };
    push(deps.extractAddress(cur.from));
    try {
      const [origTo, origCc] = await invoke<[string, string]>("message_recipients", {
        folder: deps.getCurrentFolder(),
        uid: cur.uid,
      });
      for (const a of `${origTo}, ${origCc}`.split(",")) push(a);
    } catch {
      /* только отправитель */
    }
    const payload: ReaderActionPayload = buildReaderActionPayload({
      kind: "reply-all",
      account: accId,
      folder: deps.getCurrentFolder(),
      uid: cur.uid,
      to: list.join(", "),
      actionSubject: deps.prefixedSubject(cur.subject, "Re"),
      body: deps.quotedOriginal(),
      origSubject: cur.subject,
      origFrom: cur.from,
    });
    void emitTo("main", "reader-action", payload).finally(() => {
      void getCurrentWindow().close();
    });
  };

  const draftAiReply = async (): Promise<void> => {
    const cur = deps.getCurrentMessage();
    if (!cur) return;
    toolbar?.setDraftBusy(true);
    try {
      const text = await invoke<string>("draft_reply", {
        folder: deps.getCurrentFolder(),
        uid: cur.uid,
        subject: cur.subject,
        from: cur.from,
      });
      dispatchCompose("reply", { body: text, aiDraft: true });
    } catch (err) {
      deps.showToast(`Не получилось написать черновик: ${String(err)}`);
    } finally {
      toolbar?.setDraftBusy(false);
    }
  };

  if (detailsEl) {
    toolbar = buildReaderToolbar(detailsEl, deps, {
      onNav: (delta) => void navigate(delta),
      onReply: () => dispatchCompose("reply"),
      onReplyAll: () => void dispatchReplyAll(),
      onForward: () => dispatchCompose("forward"),
      onAnalyze: () => {
        const cur = deps.getCurrentMessage();
        if (cur) void deps.requestAnalysis(cur);
      },
      onDraftReply: () => void draftAiReply(),
      onShowImages: () => {
        imagesShown = true;
        applyFrameHtml();
        toolbar?.updateImagesState(false);
      },
      onJumpAttachments: () => {
        attachListEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      },
      onMoveToFolder: (target, toastText) => void moveCurrentToFolder(target, toastText),
      onToggleSeen: () => void toggleSeen(),
      onRestoreSpam: () => void restoreFromSpam(),
      onMoveKind: (kind) => void moveKind(kind),
      onTranslate: () => void deps.translateCurrent(),
      onAddContact: () => void deps.addCurrentSenderToBook(),
      onTogglePaper: () => {
        const html = deps.getCurrentBodyHtml();
        if (!html) return;
        const currentlyDark = effectiveDarkPaper(html);
        paperOverride = currentlyDark ? "light" : "dark";
        applyFrameHtml();
      },
      onSaveEml: () => void saveEml(),
    });
    toolbar.updateMoveFolders(readerFolders, deps.getActiveAccountId(), deps.getCurrentFolder());
  }

  initReaderGeometry();

  // TASK-094: окно переиспользуется — другое письмо приходит событием.
  void listen<ReaderPayload>("reader-show", (e) => {
    const payload = e.payload;
    if (!payload) return;
    void (async () => {
      const prevAccount = deps.getActiveAccountId();
      const prevFolder = deps.getCurrentFolder();
      if (payload.account) deps.setActiveAccountId(payload.account);
      if (payload.folder !== prevFolder) {
        deps.setCurrentFolder(payload.folder);
        deps.clearRecipientsCache();
      }
      // TASK-112: всегда обновляем список папки, чтобы счётчик «X из Y» и пред/след не устаревали.
      readerList = await loadFolderList(payload.folder);
      if (payload.folder !== prevFolder || (payload.account && payload.account !== prevAccount)) {
        toolbar?.updateMoveFolders(
          readerFolders,
          deps.getActiveAccountId(),
          deps.getCurrentFolder(),
        );
      }
      const known = readerList.find((x) => x.uid === payload.uid);
      const m: ReaderMessageHeader = known ?? {
        uid: payload.uid,
        seq: 0,
        from: payload.from,
        subject: payload.subject,
        date: payload.date,
        seen: true,
        flagged: false,
        to: "",
        cc: "",
      };
      await showMessage(m);
    })();
  });

  const initial: ReaderMessageHeader =
    readerList.find((m) => m.uid === p.uid) ?? {
      uid: p.uid,
      seq: 0,
      from: p.from,
      subject: p.subject,
      date: p.date,
      seen: true,
      flagged: false,
    };
  await showMessage(initial);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (toolbar?.closeMenu()) return;
      void getCurrentWindow().close();
    }
    if ((e.altKey || e.ctrlKey) && e.key === "ArrowDown") void navigate(1);
    if ((e.altKey || e.ctrlKey) && e.key === "ArrowUp") void navigate(-1);
  });
}
