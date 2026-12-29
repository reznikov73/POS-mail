import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatBytesCompact,
  isAutomatedSender,
  isMarketingNoise,
  isValidEmail,
  matchesParsedSearch,
  parseRecipientTokens,
  parseSearchQuery,
} from "../src/search-helpers.ts";

describe("parseSearchQuery & matchesParsedSearch", () => {
  it("extracts from:, has:attach and free text cleanly", () => {
    const p = parseSearchQuery("from:1c.ru has:attach акт сверки");
    assert.deepEqual(p.from, ["1c.ru"]);
    assert.equal(p.hasAttach, true);
    assert.equal(p.text, "акт сверки");
  });

  it("filters messages by operators", () => {
    const p = parseSearchQuery("from:taxcom.ru has:attach");
    assert.equal(
      matchesParsedSearch({ from: "ООО «Такском» <noreply@taxcom.ru>", subject: "Акт", has_attachments: true }, p),
      true,
    );
    assert.equal(
      matchesParsedSearch({ from: "ООО «Такском» <noreply@taxcom.ru>", subject: "Акт", has_attachments: false }, p),
      false,
    );
    assert.equal(
      matchesParsedSearch({ from: "other@example.com", subject: "taxcom.ru", has_attachments: true }, p),
      false,
    );
  });
});

describe("Smart Feed safety rules", () => {
  it("never puts bank statements or security alerts into marketing noise", () => {
    assert.equal(isMarketingNoise("noreply@bank.ru", "Рассылка", "низкая", "Выписка за декабрь готова"), false);
    assert.equal(isMarketingNoise("no-reply@google.com", "Уведомление", "низкая", "Новый вход в аккаунт"), false);
    assert.equal(isMarketingNoise("promo@shop.ru", "Реклама", "низкая", "Скидка 50% на всё"), true);
  });

  it("detects automated senders", () => {
    assert.equal(isAutomatedSender("AutoITS <autoits@1c.ru>"), true);
    assert.equal(isAutomatedSender("Иван Петров <ivan@client.ru>"), false);
  });
});

describe("Recipient chips helpers", () => {
  it("extracts emails from pasted lists and validates them", () => {
    assert.deepEqual(parseRecipientTokens("Иван <a@b.ru>; c@d.ru, test@poson.ru"), [
      "a@b.ru",
      "c@d.ru",
      "test@poson.ru",
    ]);
    assert.equal(isValidEmail("ivan@poson.ru"), true);
    assert.equal(isValidEmail("not-an-email"), false);
    assert.equal(formatBytesCompact(1536), "2 КБ");
    assert.equal(formatBytesCompact(2 * 1024 * 1024), "2.0 МБ");
  });
});
