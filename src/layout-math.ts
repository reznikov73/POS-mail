export type LayoutPanelId = "folders" | "list" | "reading";

export interface LayoutState {
  rows: LayoutPanelId[][];
  weights: Record<LayoutPanelId, number>;
  rowWeights: number[];
  collapsed: Record<LayoutPanelId, boolean>;
}

export const LAYOUT_PANEL_LIST: readonly LayoutPanelId[] = ["folders", "list", "reading"];

export const LAYOUT_DEFAULTS: LayoutState = {
  rows: [["folders", "list", "reading"]],
  // Дефолт согласован с пользователем (окт 2026): [Папки|Письма|Письмо], узкие папки, широкое письмо.
  weights: { folders: 0.2827, list: 1.2443, reading: 2.023 },
  rowWeights: [1],
  collapsed: { folders: false, list: false, reading: false },
};

export const CONTACTS_COL_LIMITS = {
  minLeft: 110,
  maxLeft: 360,
  defaultLeft: 150,
  minRight: 200,
  maxRight: 460,
  defaultRight: 232,
  minCenter: 220,
  splitsWidth: 10,
} as const;

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function sanitizeWeight(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

export function sanitizeWeights(
  raw: Partial<Record<LayoutPanelId, unknown>> | undefined,
): Record<LayoutPanelId, number> {
  return {
    folders: sanitizeWeight(raw?.folders, LAYOUT_DEFAULTS.weights.folders),
    list: sanitizeWeight(raw?.list, LAYOUT_DEFAULTS.weights.list),
    reading: sanitizeWeight(raw?.reading, LAYOUT_DEFAULTS.weights.reading),
  };
}

export function isValidLayoutRows(rows: unknown): rows is LayoutPanelId[][] {
  if (!Array.isArray(rows) || rows.length < 1) return false;
  if (!rows.every((r) => Array.isArray(r) && r.length >= 1)) return false;
  const flat = rows.flat();
  if (flat.length !== 3 || new Set(flat).size !== 3) return false;
  return flat.every((p) => LAYOUT_PANEL_LIST.includes(p as LayoutPanelId));
}

export function sanitizeLayoutState(raw: unknown): LayoutState | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<LayoutState>;
  if (!isValidLayoutRows(s.rows)) return null;
  return {
    rows: s.rows.map((r) => [...r]),
    weights: sanitizeWeights(s.weights),
    rowWeights: s.rows.map((_, i) => sanitizeWeight(s.rowWeights?.[i], 1)),
    collapsed: {
      folders: Boolean(s.collapsed?.folders),
      list: Boolean(s.collapsed?.list),
      reading: Boolean(s.collapsed?.reading),
    },
  };
}

export function computeSplitWeights(params: {
  sumW: number;
  sumPx: number;
  targetPx: number;
  minA: number;
  minB: number;
}): { wa: number; wb: number; pa: number } | null {
  const { sumW, sumPx, targetPx, minA, minB } = params;
  if (!Number.isFinite(sumPx) || sumPx <= 0 || !Number.isFinite(sumW) || sumW <= 0) {
    return null;
  }
  const safeMinA = Math.max(0, Number.isFinite(minA) ? minA : 0);
  const safeMinB = Math.max(0, Number.isFinite(minB) ? minB : 0);
  const minSum = safeMinA + safeMinB;
  let pa: number;
  if (sumPx <= minSum) {
    pa = minSum > 0 ? (sumPx * safeMinA) / minSum : sumPx / 2;
  } else {
    pa = clamp(targetPx, safeMinA, sumPx - safeMinB);
  }
  const wa = Math.max(0.01, (sumW * pa) / sumPx);
  const wb = Math.max(0.01, sumW - wa);
  return { wa, wb, pa };
}

export function sanitizeCol(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, min, max) : fallback;
}

export function fitContactColsToWidth(
  rawLeft: unknown,
  rawRight: unknown,
  shellW: number,
): { left: number; right: number } {
  const {
    minLeft,
    maxLeft,
    defaultLeft,
    minRight,
    maxRight,
    defaultRight,
    minCenter,
    splitsWidth,
  } = CONTACTS_COL_LIMITS;
  let left = sanitizeCol(rawLeft, defaultLeft, minLeft, maxLeft);
  let right = sanitizeCol(rawRight, defaultRight, minRight, maxRight);
  if (!Number.isFinite(shellW) || shellW <= 0) {
    return { left, right };
  }
  const available = Math.max(minLeft + minRight, shellW - minCenter - splitsWidth);
  if (left + right > available) {
    // Сначала поджимаем более широкую правую карточку, затем левую колонку групп.
    right = Math.max(minRight, available - left);
    if (left + right > available) {
      left = Math.max(minLeft, available - right);
    }
  }
  return { left, right };
}
