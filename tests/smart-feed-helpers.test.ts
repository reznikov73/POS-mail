import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeadlineDays,
  classifyFeedItem,
  classifyFinanceOrRisk,
  compareAllMailNewestFirst,
  formatDayGroupLabel,
  clusterNoiseStacks,
  computeWaitingItems,
  extractAmount,
  formatWaitAge,
  computeSnoozeOptions,
  formatBytesShort,
  isMutedSender,
  isObviousSpam,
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

describe("smart-feed v3 helpers", () => {
  it("computes snooze options skipping today evening after 17:30", () => {
    const morning = computeSnoozeOptions(new Date(2026, 11, 30, 10, 0, 0));
    assert.equal(morning.map((o) => o.id).join(","), "today_evening,tomorrow,next_monday");
    assert.equal(morning[0].iso, "2026-12-30");
    assert.equal(morning[1].iso, "2026-12-31");
    assert.equal(morning[2].iso, "2027-01-04");

    const evening = computeSnoozeOptions(new Date(2026, 11, 30, 19, 0, 0));
    assert.equal(evening.map((o) => o.id).join(","), "tomorrow,next_monday");
  });

  it("flags obvious spam without touching banks, receipts, or security alerts", () => {
    assert.equal(
      isObviousSpam({ from: "promo@loan.ru", subject: "Одобрено 5 млн без залога!" }),
      true,
    );
    assert.equal(
      isObviousSpam({ from: "x@y.ru", subject: "Спецпредложение", category: "спам" }),
      true,
    );
    assert.equal(
      isObviousSpam({ from: "bank@tbank.ru", subject: "Выписка по счёту № 12" }),
      false,
    );
    assert.equal(
      isObviousSpam({ from: "noreply@taxcom.ru", subject: "Одобрено 5 млн — проверка кода безопасности" }),
      false,
    );
  });

  it("formats attachment sizes concisely", () => {
    assert.equal(formatBytesShort(512), "512 Б");
    assert.equal(formatBytesShort(312 * 1024), "312 КБ");
    assert.equal(formatBytesShort(1.5 * 1024 * 1024), "1,5 МБ");
  });
});


describe("all-mail helpers", () => {
  it("classifies unparsed items with neutral unparsed badge while keeping noise flag", () => {
    const regular = classifyFeedItem({
      from: "Client <ivan@partner.ru>",
      subject: "Вопрос по поставке",
      seen: false,
      hasDue: false,
      analysis: null,
    });
    assert.deepEqual(regular.categories, ["unparsed"]);
    assert.equal(regular.primary, "unparsed");
    assert.equal(regular.isNoisy, false);
    assert.equal(regular.wantsReply, true);

    const promo = classifyFeedItem({
      from: "promo@shop.ru",
      subject: "Скидка 50% — рассылка недели. Отписаться",
      seen: false,
      hasDue: false,
      analysis: null,
    });
    assert.deepEqual(promo.categories, ["unparsed"]);
    assert.equal(promo.isNoisy, true);
  });

  it("classifies multi-category analyzed items and calm notifications", () => {
    const multi = classifyFeedItem({
      from: "Anna <a@vendor.ru>",
      subject: "Счёт №12 на оплату",
      seen: false,
      hasDue: true,
      analysis: {
        summary: "Просит подтвердить оплату до 3 января",
        category: "работа",
        importance: "high",
        tasks: ["Оплатить счёт"],
        actions: ["Ответить"],
      },
    });
    assert.deepEqual(multi.categories, ["reply", "finance", "task"]);
    assert.equal(multi.primary, "reply");

    const noise = classifyFeedItem({
      from: "digest@news.ru",
      subject: "Дайджест",
      seen: true,
      hasDue: false,
      analysis: {
        summary: "Новости сервиса",
        category: "рассылка",
        importance: "low",
        tasks: [],
        actions: [],
      },
    });
    assert.deepEqual(noise.categories, ["noise"]);
    assert.equal(noise.primary, "noise");

    const calm = classifyFeedItem({
      from: "info@company.ru",
      subject: "Вход в кабинет",
      seen: true,
      hasDue: false,
      analysis: {
        summary: "Уведомление о входе",
        category: "уведомление",
        importance: "low",
        tasks: [],
        actions: [],
      },
    });
    assert.deepEqual(calm.categories, []);
    assert.equal(calm.primary, "other");
  });

  it("formats Russian day group labels and sorts newest first", () => {
    const now = new Date(2026, 11, 31, 14, 0, 0);
    assert.equal(formatDayGroupLabel("2026-12-31T08:00:00", now), "Сегодня");
    assert.equal(formatDayGroupLabel("2026-12-30T21:00:00", now), "Вчера");
    assert.equal(formatDayGroupLabel("2026-12-25T10:00:00", now), "25 декабря");
    assert.equal(formatDayGroupLabel("2025-11-03T10:00:00", now), "3 ноября 2025");
    assert.equal(formatDayGroupLabel("not-a-date", now), "Без даты");

    const sorted = [
      { date: "2026-12-29T10:00:00Z", uid: 1 },
      { date: "bad", uid: 99 },
      { date: "2026-12-31T10:00:00Z", uid: 2 },
      { date: "2026-12-31T10:00:00Z", uid: 5 },
    ].sort(compareAllMailNewestFirst);
    assert.deepEqual(sorted.map((x) => x.uid), [5, 2, 1, 99]);
  });
});
