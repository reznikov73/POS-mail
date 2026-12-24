import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONTACTS_COL_LIMITS,
  LAYOUT_DEFAULTS,
  computeSplitWeights,
  fitContactColsToWidth,
  isValidLayoutRows,
  sanitizeLayoutState,
  sanitizeWeight,
  sanitizeWeights,
} from "../src/layout-math.ts";

describe("sanitizeWeight / sanitizeWeights", () => {
  it("falls back for invalid numbers", () => {
    assert.equal(sanitizeWeight(NaN, 1.5), 1.5);
    assert.equal(sanitizeWeight(Infinity, 1.5), 1.5);
    assert.equal(sanitizeWeight(-2, 1.5), 1.5);
    assert.equal(sanitizeWeight(0, 1.5), 1.5);
    assert.equal(sanitizeWeight("1", 1.5), 1.5);
    assert.equal(sanitizeWeight(0.8, 1.5), 0.8);
  });

  it("replaces broken weights with defaults", () => {
    const out = sanitizeWeights({ folders: -5, list: NaN, reading: 2.5 });
    assert.equal(out.folders, LAYOUT_DEFAULTS.weights.folders);
    assert.equal(out.list, LAYOUT_DEFAULTS.weights.list);
    assert.equal(out.reading, 2.5);
  });
});

describe("isValidLayoutRows / sanitizeLayoutState", () => {
  it("accepts valid rows and rejects duplicates/missing panels", () => {
    assert.equal(isValidLayoutRows([["folders", "list", "reading"]]), true);
    assert.equal(isValidLayoutRows([["folders", "list"], ["reading"]]), true);
    assert.equal(isValidLayoutRows([["folders", "folders", "reading"]]), false);
    assert.equal(isValidLayoutRows([["folders", "list"]]), false);
    assert.equal(isValidLayoutRows([["folders", "list", "unknown"]]), false);
  });

  it("normalizes corrupted saved state cleanly", () => {
    const s = sanitizeLayoutState({
      rows: [["folders", "list"], ["reading"]],
      weights: { folders: 0, list: Infinity, reading: 3 },
      rowWeights: [-1, 2],
      collapsed: { folders: 1, list: false, reading: undefined },
    });
    assert.ok(s);
    assert.equal(s.weights.folders, LAYOUT_DEFAULTS.weights.folders);
    assert.equal(s.weights.list, LAYOUT_DEFAULTS.weights.list);
    assert.equal(s.weights.reading, 3);
    assert.deepEqual(s.rowWeights, [1, 2]);
    assert.deepEqual(s.collapsed, { folders: true, list: false, reading: false });
  });
});

describe("computeSplitWeights", () => {
  it("returns null on zero or invalid container metrics", () => {
    assert.equal(computeSplitWeights({ sumW: 1, sumPx: 0, targetPx: 50, minA: 110, minB: 110 }), null);
    assert.equal(computeSplitWeights({ sumW: 0, sumPx: 500, targetPx: 250, minA: 110, minB: 110 }), null);
    assert.equal(computeSplitWeights({ sumW: 1, sumPx: NaN, targetPx: 250, minA: 110, minB: 110 }), null);
  });

  it("respects light-theme 220px min-width on folder panel", () => {
    const res = computeSplitWeights({ sumW: 2, sumPx: 600, targetPx: 100, minA: 220, minB: 110 });
    assert.ok(res);
    assert.equal(res.pa, 220);
    assert.ok(Math.abs(res.wa - (2 * 220) / 600) < 1e-6);
    assert.ok(Math.abs(res.wb - (2 - res.wa)) < 1e-6);
  });

  it("avoids negative weights when sumPx is smaller than minA + minB", () => {
    const res = computeSplitWeights({ sumW: 2, sumPx: 200, targetPx: 10, minA: 220, minB: 110 });
    assert.ok(res);
    assert.ok(res.wa > 0);
    assert.ok(res.wb > 0);
  });
});

describe("fitContactColsToWidth", () => {
  it("keeps preferred widths when the shell is wide enough", () => {
    const res = fitContactColsToWidth(220, 320, 1000);
    assert.deepEqual(res, { left: 220, right: 320 });
  });

  it("shrinks side panes to preserve the center column on narrow windows", () => {
    const res = fitContactColsToWidth(360, 460, 760);
    const maxCombined = 760 - CONTACTS_COL_LIMITS.minCenter - CONTACTS_COL_LIMITS.splitsWidth;
    assert.ok(res.left + res.right <= maxCombined);
    assert.ok(res.left >= CONTACTS_COL_LIMITS.minLeft);
    assert.ok(res.right >= CONTACTS_COL_LIMITS.minRight);
  });

  it("falls back cleanly for non-finite saved values", () => {
    const res = fitContactColsToWidth(NaN, -100, 900);
    assert.deepEqual(res, {
      left: CONTACTS_COL_LIMITS.defaultLeft,
      right: CONTACTS_COL_LIMITS.minRight,
    });
  });
});
