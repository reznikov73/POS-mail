import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeadlineDays,
  classifyFinanceOrRisk,
  clusterNoiseStacks,
  computeWaitingItems,
  extractAmount,
  formatWaitAge,
  isMutedSender,
  parseAnyDueIso,
} from "../src/smart-feed-helpers.ts";

describe("smart-feed-helpers", () => {
  it("extracts monetary amounts in rubles and currency", () => {
    assert.equal(extractAmount("Счёт №2257 на сумму 48 500 ₽ до пятницы"), "48 500 ₽");
    assert.equal(extractAmount("Оплата 12 300,50 руб. подтверждена"), "12 300,50 ₽");
    assert.equal(extractAmount("Total: $1,250.00 due"), "$1,250.00");
    assert.equal(extractAmount("Простое письмо без цифр"), "");
  });

  it("classifies finance and risk emails accurately", () => {
    assert.equal(classifyFinanceOrRisk("Замена ФН", "", "").match, true);
    assert.equal(classifyFinanceOrRisk("Замена ФН", "", "").tag, "ФН · Риск");
    assert.equal(classifyFinanceOrRisk("Счёт на оплату №2257", "", "").tag, "Счёт");
    assert.equal(classifyFinanceOrRisk("Приглашение на вебинар", "Курсы", "обучение").match, false);
  });

  it("formats wait age with tones", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    assert.deepEqual(formatWaitAge("2026-12-30T09:00:00Z", now), { label: "3 ч", tone: "calm", hours: 3 });
    assert.equal(formatWaitAge("2026-12-28T10:00:00Z", now).tone, "warn");
    assert.equal(formatWaitAge("2026-12-25T10:00:00Z", now).tone, "hot");
  });

  it("parses ISO, dotted, and Russian dates and builds 14-day strip", () => {
    const now = new Date(2026, 11, 29);
    assert.equal(parseAnyDueIso("2027-01-13", now), "2027-01-13");
    assert.equal(parseAnyDueIso("до 13.01.2027", now), "2027-01-13");
    assert.equal(parseAnyDueIso("13 янв 2027", now), "2027-01-13");
    const strip = buildDeadlineDays(now, 14);
    assert.equal(strip.length, 14);
    assert.equal(strip[0].iso, "2026-12-29");
  });

  it("clusters newsletter stacks by sender", () => {
    const stacks = clusterNoiseStacks([
      { folder: "a", uid: 1, from: "1C <info@1c.ru>", subject: "1CN1" },
      { folder: "a", uid: 2, from: "1C <info@1c.ru>", subject: "1CN2" },
      { folder: "a", uid: 3, from: "Shop <sale@shop.ru>", subject: "Promo" },
    ]);
    assert.equal(stacks.length, 2);
    assert.equal(stacks[0].items.length, 2);
  });

  it("computes unanswered sent emails older than 48h", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const sent = [
      { folder: "a::Sent", uid: 1, to: "client@a.ru", subject: "КП", date: "2026-12-25T10:00:00Z", thread_key: "t1" },
      { folder: "a::Sent", uid: 2, to: "client@b.ru", subject: "Вопрос", date: "2026-12-25T10:00:00Z", thread_key: "t2" },
    ];
    const received = [
      { folder: "a::INBOX", uid: 9, from: "client@b.ru", subject: "Re: Вопрос", date: "2026-12-26T10:00:00Z", thread_key: "t2" },
    ];
    const waiting = computeWaitingItems(sent, received, now, 48);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].uid, 1);
  });

  it("checks muted senders list", () => {
    assert.equal(isMutedSender("Spammer <ads@promo.ru>", ["ads@promo.ru"]), true);
    assert.equal(isMutedSender("Client <ceo@client.ru>", ["ads@promo.ru"]), false);
  });
});
