/**
 * Чистая логика и контракты отдельного окна чтения письма.
 * Без DOM и Tauri-зависимостей, чтобы всё проверялось unit-тестами.
 */

export interface ReaderPayload {
  account: string;
  folder: string;
  uid: number;
  subject: string;
  from: string;
  date: string;
}

export type ReaderActionKind = "reply" | "reply-all" | "forward";

export interface ReaderActionPayload {
  kind: ReaderActionKind;
  account: string;
  to: string;
  subject: string;
  body: string;
  folder?: string;
  uid?: number;
  /** Исходное письмо из окна чтения (не зависит от выбора в главном окне). */
  origSubject?: string;
  origFrom?: string;
  /** Черновик, созданный ИИ прямо из окна чтения. */
  aiDraft?: boolean;
}

export interface ReaderFolderOption {
  key: string;
  label: string;
}

export interface ReaderGeom {
  w: number;
  h: number;
}

export const READER_GEOM_DEFAULTS: ReaderGeom = {
  w: 980,
  h: 760,
};

export const READER_GEOM_MIN: ReaderGeom = {
  w: 620,
  h: 460,
};

export const READER_GEOM_STORAGE_KEY = "soroka.readerGeom";

export const COMPOSE_GEOM_DEFAULTS: ReaderGeom = {
  w: 900,
  h: 760,
};

export const COMPOSE_GEOM_MIN: ReaderGeom = {
  w: 680,
  h: 560,
};

export const COMPOSE_GEOM_STORAGE_KEY = "soroka.composeGeom";

/** «1 строка», «2 строки», «5 строк». */
export function formatLinesRu(n: number): string {
  const abs = Math.abs(Math.trunc(n));
  const d = abs % 10;
  const dd = abs % 100;
  const w =
    d === 1 && dd !== 11 ? "строка" : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? "строки" : "строк";
  return `${abs} ${w}`;
}

/**
 * Определяет, безопасно ли красить HTML-письмо в тёмную бумагу.
 * Если письмо задаёт собственные цвета/фон, оставляем светлую бумагу, чтобы текст не стал нечитаемым.
 */
export function shouldUseDarkPaper(html: string, isDark: boolean): boolean {
  if (!isDark) return false;
  if (/\b(bgcolor|background(?:-color)?|color)\s*[:=]/i.test(html)) return false;
  return true;
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

export function parseReaderPayload(search: string): ReaderPayload | null {
  const raw = new URLSearchParams(search).get("d");
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  if (typeof p.folder !== "string" || !p.folder.trim()) return null;
  if (typeof p.uid !== "number" || !Number.isFinite(p.uid) || p.uid <= 0) return null;
  return {
    account: typeof p.account === "string" ? p.account : "",
    folder: p.folder,
    uid: Math.trunc(p.uid),
    subject: typeof p.subject === "string" ? p.subject : "",
    from: typeof p.from === "string" ? p.from : "",
    date: typeof p.date === "string" ? p.date : "",
  };
}

export function sanitizeReaderGeom(
  raw: unknown,
  minW = READER_GEOM_MIN.w,
  minH = READER_GEOM_MIN.h,
): ReaderGeom {
  if (!raw || typeof raw !== "object") {
    return { ...READER_GEOM_DEFAULTS };
  }
  const g = raw as Record<string, unknown>;
  if (!isPositiveFinite(g.w) || !isPositiveFinite(g.h)) {
    return { ...READER_GEOM_DEFAULTS };
  }
  if (g.w < minW || g.h < minH) {
    return { ...READER_GEOM_DEFAULTS };
  }
  return {
    w: Math.round(g.w),
    h: Math.round(g.h),
  };
}

/**
 * Tauri `innerSize()` возвращает физические пиксели, а `new WebviewWindow`
 * принимает логические. Конвертируем с учётом scaleFactor, чтобы окно не росло
 * на HiDPI-экранах при каждом повторном открытии.
 */
export function physicalToLogicalGeom(
  width: number,
  height: number,
  scaleFactor: number,
  minW = READER_GEOM_MIN.w,
  minH = READER_GEOM_MIN.h,
): ReaderGeom {
  const safeScale = isPositiveFinite(scaleFactor) ? scaleFactor : 1;
  const logicalW = isPositiveFinite(width) ? width / safeScale : READER_GEOM_DEFAULTS.w;
  const logicalH = isPositiveFinite(height) ? height / safeScale : READER_GEOM_DEFAULTS.h;
  return {
    w: Math.max(minW, Math.round(logicalW)),
    h: Math.max(minH, Math.round(logicalH)),
  };
}

export function formatReaderTitle(subject: string): string {
  const clean = subject.trim() || "письмо";
  return `POS Mail — ${clean}`.slice(0, 90);
}

export function formatReaderPosition(index: number, total: number): string {
  if (total <= 0 || index < 0 || index >= total) return "";
  return `${index + 1} из ${total}`;
}

export function computeNeighborIndex(
  length: number,
  currentIndex: number,
  delta: number,
): number | null {
  if (length <= 0) return null;
  const base = currentIndex < 0 ? 0 : currentIndex;
  const next = Math.max(0, Math.min(length - 1, base + delta));
  return next === currentIndex ? null : next;
}

export function findTargetFolderKey(
  folders: readonly { name: string }[],
  accountId: string,
  patterns: readonly string[],
  resolveLabel: (folderKey: string) => string,
): string | null {
  const prefix = `${accountId}::`;
  for (const f of folders) {
    if (!f.name.startsWith(prefix)) continue;
    const label = resolveLabel(f.name).toLowerCase();
    if (patterns.some((p) => label.startsWith(p))) return f.name;
  }
  return null;
}

export function getMoveTargetFolders(
  folders: readonly { name: string }[],
  accountId: string,
  currentFolder: string,
  resolveLabel: (folderKey: string) => string,
): ReaderFolderOption[] {
  const prefix = `${accountId}::`;
  const out: ReaderFolderOption[] = [];
  for (const f of folders) {
    if (!f.name.startsWith(prefix) || f.name === currentFolder) continue;
    out.push({ key: f.name, label: resolveLabel(f.name) });
  }
  return out;
}

export function removeMessageAndPickNext<T extends { uid: number }>(
  list: readonly T[],
  uid: number,
  currentIndex: number,
): { list: T[]; nextIndex: number; next: T | null } {
  const remaining = list.filter((m) => m.uid !== uid);
  if (remaining.length === 0) {
    return { list: [], nextIndex: -1, next: null };
  }
  const safeIndex = Math.max(0, Math.min(remaining.length - 1, currentIndex < 0 ? 0 : currentIndex));
  return {
    list: remaining,
    nextIndex: safeIndex,
    next: remaining[safeIndex],
  };
}

export function buildReaderActionPayload(params: {
  kind: ReaderActionKind;
  account: string;
  folder: string;
  uid: number;
  to: string;
  actionSubject: string;
  body: string;
  origSubject: string;
  origFrom: string;
  aiDraft?: boolean;
}): ReaderActionPayload {
  return {
    kind: params.kind,
    account: params.account,
    folder: params.folder,
    uid: params.uid,
    to: params.to,
    subject: params.actionSubject,
    body: params.body,
    origSubject: params.origSubject,
    origFrom: params.origFrom,
    ...(params.aiDraft ? { aiDraft: true } : {}),
  };
}

const TEXT_HTML_TAG_RE = /<(div|p|br|table|span|html|body)\b[^>]*>/i;
const RICH_HTML_TAG_RE =
  /<(div|table|span|a|img|h[1-6]|ul|ol|li|code|strong|em|blockquote)\b[^>]*>/i;
const ESCAPED_HTML_TAG_RE = /&lt;\/?(div|p|br|table|span|html|body)\b/i;

/**
 * Решает, нужно ли рендерить text-часть письма как HTML.
 * Нужен для старых черновиков, ушедших на IMAP как text/plain с сырыми тегами:
 * mail-parser оборачивает их в синтетический <html><body>&lt;div&gt;…</body></html>.
 */
export function shouldRenderTextAsHtml(
  html?: string | null,
  text?: string | null,
): boolean {
  if (!text || !TEXT_HTML_TAG_RE.test(text)) return false;
  if (!html) return true;
  if (RICH_HTML_TAG_RE.test(html)) return false;
  return ESCAPED_HTML_TAG_RE.test(html) || !/<[a-z!][^>]*>/i.test(html);
}
