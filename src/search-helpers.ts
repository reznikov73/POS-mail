/** Pure helpers for search operators, search history, Smart Feed noise guard, and compose chips. */

export interface ParsedSearch {
  from: string[];
  hasAttach: boolean;
  text: string;
}

const SEARCH_HISTORY_KEY = "soroka.searchHistory.v1";
const SEARCH_HISTORY_LIMIT = 5;

export function parseSearchQuery(raw: string): ParsedSearch {
  const from: string[] = [];
  let hasAttach = false;
  const textParts: string[] = [];

  for (const token of raw.trim().split(/\s+/)) {
    if (!token) continue;
    const low = token.toLowerCase();
    if (low.startsWith("from:") && token.length > 5) {
      from.push(low.slice(5).replace(/^["']|["']$/g, ""));
    } else if (low === "has:attach" || low === "has:attachment" || low === "has:вложения" || low === "has:файл") {
      hasAttach = true;
    } else {
      textParts.push(low);
    }
  }

  return {
    from,
    hasAttach,
    text: textParts.join(" "),
  };
}

export function matchesParsedSearch(
  m: { from: string; subject: string; has_attachments?: boolean },
  parsed: ParsedSearch,
): boolean {
  if (parsed.hasAttach && !m.has_attachments) return false;
  if (parsed.from.length > 0) {
    const fLow = m.from.toLowerCase();
    if (!parsed.from.every((f) => fLow.includes(f))) return false;
  }
  if (parsed.text) {
    const subLow = m.subject.toLowerCase();
    const fLow = m.from.toLowerCase();
    const words = parsed.text.split(/\s+/).filter(Boolean);
    if (!words.every((w) => subLow.includes(w) || fLow.includes(w))) return false;
  }
  return true;
}

export function loadSearchHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, SEARCH_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function pushSearchHistory(query: string): string[] {
  const q = query.trim();
  if (!q) return loadSearchHistory();
  const next = [q, ...loadSearchHistory().filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(
    0,
    SEARCH_HISTORY_LIMIT,
  );
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
  return next;
}

const PROTECTED_SERVICE_WORDS = [
  "выписк",
  "квитанц",
  "чек ",
  "счёт",
  "счет ",
  "счета ",
  "оплат",
  "платёж",
  "платеж",
  "код подтверж",
  "подтвердите",
  "безопасност",
  "новый вход",
  "парол",
  "договор",
  "приостанов",
  "блокиров",
  "требован",
  "штраф",
  "налог",
];

/** True only for marketing/newsletter noise — explicitly protects bank/security/billing notices. */
export function isMarketingNoise(
  from: string,
  category: string,
  importance: string,
  subject: string,
): boolean {
  const subjLow = subject.toLowerCase();
  const fromLow = from.toLowerCase();
  const catLow = category.trim().toLowerCase();
  const impLow = importance.trim().toLowerCase();

  if (PROTECTED_SERVICE_WORDS.some((w) => subjLow.includes(w))) return false;
  if (catLow === "финансы" || catLow === "госорган" || catLow === "клиент" || catLow === "личное" || catLow === "осторожно") {
    return false;
  }
  if (impLow === "высокая") return false;
  if (catLow === "реклама" || catLow === "рассылка" || catLow === "рассылки" || catLow === "социальные сети") {
    return true;
  }
  if (impLow === "низкая") return true;
  if (/newsletter|promo@|marketing@|digest@/.test(fromLow)) return true;
  return false;
}

/** True for automated senders that normally do not expect a human reply. */
export function isAutomatedSender(from: string): boolean {
  const low = from.toLowerCase();
  return /noreply|no-reply|donotreply|don't reply|mailer-daemon|notification|notify@|sendrate@|autoits@|news@/.test(low);
}

/** Extracts email tokens from pasted lists like: "Имя <a@b.ru>; c@d.ru, e@f.com". */
export function parseRecipientTokens(raw: string): string[] {
  const parts = raw
    .split(/[;,\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const lt = part.lastIndexOf("<");
    const gt = part.lastIndexOf(">");
    if (lt !== -1 && gt > lt) {
      const addr = part.slice(lt + 1, gt).trim();
      if (addr) out.push(addr);
    } else {
      out.push(part);
    }
  }
  return out;
}

export function isValidEmail(addr: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(addr.trim());
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
