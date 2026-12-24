import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  READER_GEOM_DEFAULTS,
  buildReaderActionPayload,
  computeNeighborIndex,
  findTargetFolderKey,
  formatReaderPosition,
  formatReaderTitle,
  getMoveTargetFolders,
  parseReaderPayload,
  physicalToLogicalGeom,
  removeMessageAndPickNext,
  sanitizeReaderGeom,
} from "../src/reader-state.ts";

describe("parseReaderPayload", () => {
  it("parses a valid payload from query string", () => {
    const raw = JSON.stringify({
      account: "acc1",
      folder: "acc1::INBOX",
      uid: 42,
      subject: "Тест",
      from: "sender@example.com",
      date: "2026-12-24T12:00:00Z",
    });
    const out = parseReaderPayload(`?reader=1&d=${encodeURIComponent(raw)}`);
    assert.deepEqual(out, {
      account: "acc1",
      folder: "acc1::INBOX",
      uid: 42,
      subject: "Тест",
      from: "sender@example.com",
      date: "2026-12-24T12:00:00Z",
    });
  });

  it("rejects missing, malformed or incomplete payloads", () => {
    assert.equal(parseReaderPayload("?reader=1"), null);
    assert.equal(parseReaderPayload("?reader=1&d=%7Bbad"), null);
    assert.equal(
      parseReaderPayload(`?reader=1&d=${encodeURIComponent(JSON.stringify({ folder: "", uid: 1 }))}`),
      null,
    );
    assert.equal(
      parseReaderPayload(
        `?reader=1&d=${encodeURIComponent(JSON.stringify({ folder: "acc1::INBOX", uid: 0 }))}`,
      ),
      null,
    );
  });
});

describe("geometry helpers", () => {
  it("falls back to defaults for corrupted or undersized geometry", () => {
    assert.deepEqual(sanitizeReaderGeom(null), READER_GEOM_DEFAULTS);
    assert.deepEqual(sanitizeReaderGeom({ w: 200, h: 300 }), READER_GEOM_DEFAULTS);
    assert.deepEqual(sanitizeReaderGeom({ w: NaN, h: 800 }), READER_GEOM_DEFAULTS);
    assert.deepEqual(sanitizeReaderGeom({ w: 1024.4, h: 768.6 }), { w: 1024, h: 769 });
  });

  it("converts HiDPI physical pixels to logical pixels clamped to minimums", () => {
    assert.deepEqual(physicalToLogicalGeom(1500, 1200, 1.5), { w: 1000, h: 800 });
    assert.deepEqual(physicalToLogicalGeom(800, 600, 2), { w: 620, h: 460 });
    assert.deepEqual(physicalToLogicalGeom(980, 760, 0), { w: 980, h: 760 });
  });
});

describe("formatting & navigation", () => {
  it("formats reader window title and position", () => {
    assert.equal(formatReaderTitle(""), "POS Mail — письмо");
    assert.equal(formatReaderTitle("Привет"), "POS Mail — Привет");
    assert.equal(formatReaderTitle("x".repeat(120)).length, 90);

    assert.equal(formatReaderPosition(2, 8), "3 из 8");
    assert.equal(formatReaderPosition(-1, 8), "");
    assert.equal(formatReaderPosition(0, 0), "");
  });

  it("computes clamped neighbor indices", () => {
    assert.equal(computeNeighborIndex(0, -1, 1), null);
    assert.equal(computeNeighborIndex(5, 0, -1), null);
    assert.equal(computeNeighborIndex(5, 4, 1), null);
    assert.equal(computeNeighborIndex(5, 2, -1), 1);
    assert.equal(computeNeighborIndex(5, 2, 1), 3);
  });
});

describe("folders & list mutations", () => {
  const folders = [
    { name: "acc1::INBOX" },
    { name: "acc1::Trash" },
    { name: "acc1::Sent" },
    { name: "acc2::Trash" },
  ];
  const label = (k: string): string => {
    const raw = k.split("::")[1] ?? "";
    if (raw === "INBOX") return "Входящие";
    if (raw === "Trash") return "Корзина";
    if (raw === "Sent") return "Отправленные";
    return raw;
  };

  it("finds target folder only within active account", () => {
    assert.equal(
      findTargetFolderKey(folders, "acc1", ["корзин", "trash"], label),
      "acc1::Trash",
    );
    assert.equal(findTargetFolderKey(folders, "acc1", ["спам", "junk"], label), null);
  });

  it("lists move target folders excluding current folder and other accounts", () => {
    assert.deepEqual(getMoveTargetFolders(folders, "acc1", "acc1::INBOX", label), [
      { key: "acc1::Trash", label: "Корзина" },
      { key: "acc1::Sent", label: "Отправленные" },
    ]);
  });

  it("removes message and picks safe next item", () => {
    const list = [{ uid: 1 }, { uid: 2 }, { uid: 3 }];
    assert.deepEqual(removeMessageAndPickNext(list, 2, 1), {
      list: [{ uid: 1 }, { uid: 3 }],
      nextIndex: 1,
      next: { uid: 3 },
    });
    assert.deepEqual(removeMessageAndPickNext(list, 3, 2), {
      list: [{ uid: 1 }, { uid: 2 }],
      nextIndex: 1,
      next: { uid: 2 },
    });
    assert.deepEqual(removeMessageAndPickNext([{ uid: 9 }], 9, 0), {
      list: [],
      nextIndex: -1,
      next: null,
    });
  });

  it("preserves origSubject and origFrom in reader action payload", () => {
    const p = buildReaderActionPayload({
      kind: "reply",
      account: "acc1",
      folder: "acc1::INBOX",
      uid: 7,
      to: "a@b.ru",
      actionSubject: "Re: Вопрос",
      body: "цитата",
      origSubject: "Вопрос",
      origFrom: "Имя <a@b.ru>",
    });
    assert.equal(p.origSubject, "Вопрос");
    assert.equal(p.origFrom, "Имя <a@b.ru>");
    assert.equal(p.subject, "Re: Вопрос");
  });
});
