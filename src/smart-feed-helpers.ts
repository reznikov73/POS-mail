/** Pure helpers for Smart Feed v2 (TASK-125): finance/risk, wait-age, stacks, waiting replies, 14-day strip, quick replies. */

import { isAutomatedSender, isMarketingNoise } from "./search-helpers.ts";

export type UrgencyGroup = "hot" | "finance" | "waiting_long" | "today" | "other";

export type FeedCategory = "reply" | "waiting" | "finance" | "task" | "noise" | "unparsed";
export type FeedPrimaryCategory = FeedCategory | "other";

export const FEED_CATEGORY_ORDER: FeedCategory[] = [
  "reply",
  "waiting",
  "finance",
  "task",
  "noise",
  "unparsed",
];

export const FEED_CATEGORY_META: Record<FeedCategory, { label: string; chipLabel: string }> = {
  reply: { label: "Ответ", chipLabel: "Ответ" },
  waiting: { label: "Ожидание", chipLabel: "Ожидание" },
  finance: { label: "Деньги", chipLabel: "Деньги" },
  task: { label: "Задача", chipLabel: "Задачи" },
  noise: { label: "Рассылка", chipLabel: "Рассылки" },
  unparsed: { label: "Без разбора", chipLabel: "Без разбора" },
};

export interface FeedAnalysisLike {
  summary: string;
  category: string;
  importance: string;
  tasks: string[];
  actions: string[];
}

export interface FeedClassification {
  isNoisy: boolean;
  wantsReply: boolean;
  inFinance: boolean;
  hasTasks: boolean;
  fin: { match: boolean; tag: string };
  categories: FeedCategory[];
  primary: FeedPrimaryCategory;
}

export interface WaitAge {
  label: string;
  tone: "calm" | "warn" | "hot";
  hours: number;
}

export interface DeadlineDay {
  iso: string;
  wd: string;
  day: number;
  isWeekend: boolean;
}

export interface QuickReply {
  label: string;
  draft: string;
}

export interface SentLike {
  folder: string;
  uid: number;
  to: string;
  subject: string;
  date: string;
  thread_key: string;
}

export interface ReceivedLike {
  folder: string;
  uid: number;
  from: string;
  subject: string;
  date: string;
  thread_key: string;
}

export function extractEmailAddress(raw: string): string {
  const m = raw.match(/<([^>\s]+@[^>\s]+)>/);
  if (m) return m[1].trim().toLowerCase();
  const m2 = raw.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  return m2 ? m2[1].trim().toLowerCase() : "";
}

export function extractSenderName(raw: string): string {
  const clean = raw.replace(/<[^>]*>/g, "").replace(/^["'\s]+|["'\s]+$/g, "").trim();
  return clean || extractEmailAddress(raw) || raw.trim();
}

export function normalizeSubjectBase(subject: string): string {
  return subject
    .replace(/^\s*(re|fwd|fw|отв|пересл)\s*:\s*/gi, "")
    .replace(/^\s*(re|fwd|fw|отв|пересл)\s*:\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function extractAmount(text: string): string {
  const patterns = [
    /\b(\d{1,3}(?:[\s\u00a0]\d{3})+(?:[.,]\d{1,2})?)\s*(₽|руб\.?|р\.|rub|usd|\$|eur|€)/i,
    /\b(\d{2,9}(?:[.,]\d{1,2})?)\s*(₽|руб\.?|rub|usd|\$|eur|€)/i,
    /([$€])\s*(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?)/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    if (m[1] === "$" || m[1] === "€") return `${m[1]}${m[2]}`;
    const num = m[1].replace(/\u00a0/g, " ").trim();
    const cur = m[2].toLowerCase().startsWith("р") || m[2] === "₽" ? "₽" : m[2].toUpperCase();
    return `${num} ${cur}`;
  }
  return "";
}

export function classifyFinanceOrRisk(
  subject: string,
  summary: string,
  category: string,
): { match: boolean; tag: string } {
  const t = `${subject} ${summary} ${category}`.toLowerCase();
  if (/замен[аы]\s+фн|фискальн\w+\s+накопител|\bфн\b/.test(t)) return { match: true, tag: "ФН · Риск" };
  if (/блокировк|заблокирован|приостанов|претензи|штраф|суд|арбитраж/.test(t)) return { match: true, tag: "Риск" };
  if (/\bэцп\b|\bкэп\b|сертификат\s+подпис|истекает\s+срок\s+действия/.test(t)) return { match: true, tag: "ЭЦП / Срок" };
  if (/сч[её]т\b|оплат|плат[её]ж|выписк|задолженност/.test(t)) return { match: true, tag: "Счёт" };
  if (/акт\b|\bупд\b|накладн|договор|подписан/.test(t)) return { match: true, tag: "Документ" };
  if (/налог|фнс|офд|касс/.test(t) && /срок|заверш|регистрац|истекает/.test(t)) return { match: true, tag: "ОФД / ФНС" };
  return { match: false, tag: "" };
}

export function extractCommitment(tasks: string[], summary: string): string {
  const cleanTasks = tasks.map((x) => x.trim()).filter(Boolean);
  if (cleanTasks.length > 0) {
    const promise = cleanTasks.find((t) => /отправ|присл|подготов|соглас|провер|оплат|подпис|позвон|переда|отвед|подтверд/i.test(t));
    return promise || cleanTasks[0];
  }
  const s = summary.trim();
  if (/(нужно|требуется|просит|необходимо|до\s+\d|подтвердить|согласовать|оплатить)/i.test(s)) {
    return s.length > 110 ? `${s.slice(0, 107)}…` : s;
  }
  return "";
}

export function formatWaitAge(dateStr: string, nowMs: number = Date.now()): WaitAge {
  const ts = Date.parse(dateStr || "");
  if (Number.isNaN(ts)) return { label: "—", tone: "calm", hours: 0 };
  const hours = Math.max(0, Math.floor((nowMs - ts) / 3_600_000));
  if (hours < 1) return { label: "только что", tone: "calm", hours: 0 };
  if (hours < 24) return { label: `${hours} ч`, tone: "calm", hours };
  const days = Math.floor(hours / 24);
  if (days < 3) return { label: `${days} дн`, tone: "warn", hours };
  return { label: `${days} дн`, tone: "hot", hours };
}

const RU_MONTHS: Record<string, number> = {
  янв: 0, январ: 0,
  фев: 1, феврал: 1,
  мар: 2, март: 2,
  апр: 3, апрел: 3,
  май: 4, мая: 4, ма: 4,
  июн: 5,
  июл: 6,
  авг: 7, август: 7,
  сен: 8, сентябр: 8,
  окт: 9, октябр: 9,
  ноя: 10, ноябр: 10,
  дек: 11, декабр: 11,
};

export function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseAnyDueIso(raw: string, now: Date = new Date()): string {
  if (!raw) return "";
  const iso = raw.match(/(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = raw.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  const ru = raw.toLowerCase().match(/(\d{1,2})\s+([а-яё]{3,})(?:\s+(\d{4}))?/);
  if (ru) {
    const key = Object.keys(RU_MONTHS).find((k) => ru[2].startsWith(k));
    if (key !== undefined) {
      const month = RU_MONTHS[key];
      const day = Math.min(31, Math.max(1, Number(ru[1])));
      let year = ru[3] ? Number(ru[3]) : now.getFullYear();
      const cand = new Date(year, month, day);
      if (!ru[3] && cand.getTime() < now.getTime() - 45 * 86_400_000) {
        year += 1;
      }
      return toLocalIsoDate(new Date(year, month, day));
    }
  }
  return "";
}

const RU_WD = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

export function buildDeadlineDays(now: Date = new Date(), count = 14): DeadlineDay[] {
  const out: DeadlineDay[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const wdIdx = d.getDay();
    out.push({
      iso: toLocalIsoDate(d),
      wd: RU_WD[wdIdx],
      day: d.getDate(),
      isWeekend: wdIdx === 0 || wdIdx === 6,
    });
  }
  return out;
}

export function urgencyGroupOf(params: {
  dueIso: string;
  ageHours: number;
  isFinance: boolean;
  importance?: string;
  now?: Date;
}): UrgencyGroup {
  const now = params.now ?? new Date();
  const todayIso = toLocalIsoDate(now);
  if (params.importance === "высокая" && params.ageHours >= 24) return "hot";
  if (params.dueIso && params.dueIso <= todayIso) return "hot";
  if (params.ageHours >= 72) return "hot";
  if (params.isFinance) return "finance";
  if (params.ageHours >= 48) return "waiting_long";
  if (params.ageHours < 24) return "today";
  return "other";
}

export function buildQuickReplies(params: {
  sender: string;
  subject: string;
  isWaiting?: boolean;
  isFinance?: boolean;
}): QuickReply[] {
  const name = extractSenderName(params.sender).split(/\s+/)[0] || "";
  const hi = name && /^[А-ЯЁA-Z]/i.test(name) && !/@/.test(name) ? `Здравствуйте, ${name}!` : "Здравствуйте!";
  if (params.isWaiting) {
    return [
      {
        label: "Мягко напомнить",
        draft: `${hi} Напоминаю о письме «${params.subject}» — подскажите, пожалуйста, удалось ли посмотреть?`,
      },
      {
        label: "Уточнить срок",
        draft: `${hi} Подскажите, когда примерно ждать обратную связь по вопросу «${params.subject}»?`,
      },
    ];
  }
  if (params.isFinance) {
    return [
      {
        label: "Подтверждаю",
        draft: `${hi} Получил письмо, передано в работу. По готовности пришлю подтверждение.`,
      },
      {
        label: "Уточнить срок",
        draft: `${hi} Уточняю детали у бухгалтерии — вернусь с точным сроком сегодня до конца дня.`,
      },
      {
        label: "Передам коллеге",
        draft: `${hi} Передал вопрос профильному специалисту, он свяжется с вами в ближайшее время.`,
      },
    ];
  }
  return [
    {
      label: "Подтверждаю",
      draft: `${hi} Подтверждаю, всё принято в работу.`,
    },
    {
      label: "Уточнить срок",
      draft: `${hi} Уточните, пожалуйста, желаемый срок и есть ли дополнительные требования?`,
    },
    {
      label: "Передам коллеге",
      draft: `${hi} Передал ваше обращение коллеге — ответит в ближайшее время.`,
    },
  ];
}

export interface NoiseStack<T> {
  id: string;
  sender: string;
  email: string;
  items: T[];
}

export function clusterNoiseStacks<T extends { from: string; subject: string; folder: string; uid: number }>(
  items: T[],
): NoiseStack<T>[] {
  const map = new Map<string, T[]>();
  const order: string[] = [];
  for (const it of items) {
    const email = extractEmailAddress(it.from);
    const key = email || it.from.trim().toLowerCase() || `${it.folder}:${it.uid}`;
    const existing = map.get(key);
    if (existing) existing.push(it);
    else {
      map.set(key, [it]);
      order.push(key);
    }
  }
  return order.map((key) => {
    const group = map.get(key)!;
    const first = group[0];
    return {
      id: `stk:${key}`,
      sender: extractSenderName(first.from),
      email: extractEmailAddress(first.from),
      items: group,
    };
  });
}

export function computeWaitingItems(
  sent: SentLike[],
  received: ReceivedLike[],
  nowMs: number = Date.now(),
  minHours = 48,
): SentLike[] {
  const latestIncomingByThread = new Map<string, number>();
  const latestIncomingBySubj = new Map<string, number>();
  for (const r of received) {
    const ts = Date.parse(r.date || "");
    if (Number.isNaN(ts)) continue;
    if (r.thread_key) {
      latestIncomingByThread.set(r.thread_key, Math.max(latestIncomingByThread.get(r.thread_key) ?? 0, ts));
    }
    const sb = normalizeSubjectBase(r.subject);
    if (sb) {
      latestIncomingBySubj.set(sb, Math.max(latestIncomingBySubj.get(sb) ?? 0, ts));
    }
  }
  const seenKey = new Set<string>();
  const out: SentLike[] = [];
  for (const s of sent) {
    const ts = Date.parse(s.date || "");
    if (Number.isNaN(ts)) continue;
    const ageHours = (nowMs - ts) / 3_600_000;
    if (ageHours < minHours || ageHours > 24 * 30) continue;
    if (!s.to.trim()) continue;
    if (s.thread_key && (latestIncomingByThread.get(s.thread_key) ?? 0) > ts) continue;
    const sb = normalizeSubjectBase(s.subject);
    if (sb && (latestIncomingBySubj.get(sb) ?? 0) > ts) continue;
    const dedup = `${s.thread_key || sb}|${extractEmailAddress(s.to)}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    out.push(s);
  }
  return out.slice(0, 30);
}

export function isMutedSender(from: string, muted: string[]): boolean {
  if (muted.length === 0) return false;
  const email = extractEmailAddress(from);
  const low = from.toLowerCase();
  return muted.some((m) => {
    const tok = m.trim().toLowerCase();
    return Boolean(tok) && (email === tok || low.includes(tok));
  });
}

export interface SnoozeOption {
  id: "today_evening" | "tomorrow" | "next_monday";
  label: string;
  iso: string;
  time: string;
  ts: number;
}

/** Варианты быстрого откладывания для меню «Отложить ▾» (TASK-126). */
export function computeSnoozeOptions(now: Date = new Date()): SnoozeOption[] {
  const out: SnoozeOption[] = [];
  if (now.getHours() < 17 || (now.getHours() === 17 && now.getMinutes() < 30)) {
    const eve = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
    out.push({
      id: "today_evening",
      label: "Сегодня в 18:00",
      iso: toLocalIsoDate(eve),
      time: "18:00",
      ts: eve.getTime(),
    });
  }
  const tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  out.push({
    id: "tomorrow",
    label: "Завтра в 09:00",
    iso: toLocalIsoDate(tom),
    time: "09:00",
    ts: tom.getTime(),
  });
  const wd = now.getDay(); // 0=Вс, 1=Пн
  const daysToMon = wd === 0 ? 1 : 8 - wd;
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysToMon, 9, 0, 0, 0);
  out.push({
    id: "next_monday",
    label: "В понедельник в 09:00",
    iso: toLocalIsoDate(mon),
    time: "09:00",
    ts: mon.getTime(),
  });
  return out;
}

const OBVIOUS_SPAM_RE =
  /(кредит\s+без|займ\s+за|одобрен[оа]?\s+\d|выигр|лотере|казино|быстрый\s+заработ|ликвидаци[яи]\s+склада|только\s+сегодня\s+скидк|успей\s+забрать|распродаж[аи]\s+до|интим|крипто\s*бонус|без\s+залога|без\s+проверок)/i;
const PROTECTED_SPAM_RE =
  /(выписк|чек|квитанц|код\s+подтвержден|одноразов|безопасност|авторизац|счёт\s*№|счет\s*№|акт\s+сверки|такском|офд|налогов|фнс|банк)/i;

/** Помечает очевидный спам/агрессивную рекламу, не трогая банки, чеки и безопасность. */
export function isObviousSpam(params: {
  from: string;
  subject: string;
  summary?: string;
  category?: string;
}): boolean {
  const hay = `${params.from} ${params.subject} ${params.summary ?? ""}`.toLowerCase();
  if (PROTECTED_SPAM_RE.test(hay)) return false;
  if ((params.category ?? "").toLowerCase() === "спам") return true;
  return OBVIOUS_SPAM_RE.test(hay);
}

/** Компактный размер вложения для строки файлов в предпросмотре. */
export function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} КБ`;
  return `${(kb / 1024).toFixed(1).replace(".", ",")} МБ`;
}


/** Единая классификация письма для пяти вкладок и общей ленты «Вся почта». */
export function classifyFeedItem(params: {
  from: string;
  subject: string;
  seen: boolean;
  hasDue: boolean;
  analysis: FeedAnalysisLike | null;
}): FeedClassification {
  const { from, subject, seen, hasDue, analysis } = params;
  if (!analysis) {
    const isNoisy = isMarketingNoise(from, "", "", subject);
    return {
      isNoisy,
      wantsReply: !isNoisy,
      inFinance: false,
      hasTasks: false,
      fin: { match: false, tag: "" },
      categories: ["unparsed"],
      primary: "unparsed",
    };
  }

  const fin = classifyFinanceOrRisk(subject, analysis.summary, analysis.category);
  const isNoisy =
    !fin.match &&
    (analysis.category === "рассылка" ||
      analysis.category === "спам" ||
      isMarketingNoise(from, analysis.category, analysis.importance, subject) ||
      (isAutomatedSender(from) && analysis.importance !== "high"));

  const wantsReply =
    !isNoisy &&
    (analysis.actions.some((x) => /ответ|reply/i.test(x)) ||
      analysis.importance === "high" ||
      (!seen && !isAutomatedSender(from) && analysis.category !== "уведомление"));

  const inFinance = !isNoisy && (fin.match || hasDue);
  const hasTasks = analysis.tasks.some((t) => Boolean(t && t.trim()));

  const categories: FeedCategory[] = [];
  if (wantsReply) categories.push("reply");
  if (inFinance) categories.push("finance");
  if (hasTasks) categories.push("task");
  if (isNoisy && categories.length === 0) categories.push("noise");

  const primary: FeedPrimaryCategory = categories[0] ?? "other";
  return { isNoisy, wantsReply, inFinance, hasTasks, fin, categories, primary };
}

const RU_MONTHS_GEN = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

/** Заголовок группы дней для ленты «Вся почта»: Сегодня / Вчера / «29 декабря». */
export function formatDayGroupLabel(dateStr: string, now: Date = new Date()): string {
  const ts = Date.parse(dateStr || "");
  if (Number.isNaN(ts)) return "Без даты";
  const d = new Date(ts);
  const todayIso = toLocalIsoDate(now);
  const itemIso = toLocalIsoDate(d);
  if (itemIso === todayIso) return "Сегодня";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (itemIso === toLocalIsoDate(yesterday)) return "Вчера";
  const base = `${d.getDate()} ${RU_MONTHS_GEN[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/** Компаратор «свежие сверху» с детерминированным разрешением равенства по uid. */
export function compareAllMailNewestFirst(
  a: { date: string; uid: number },
  b: { date: string; uid: number },
): number {
  const ta = Date.parse(a.date || "");
  const tb = Date.parse(b.date || "");
  const na = Number.isNaN(ta) ? -Infinity : ta;
  const nb = Number.isNaN(tb) ? -Infinity : tb;
  if (na !== nb) return nb - na;
  return b.uid - a.uid;
}
