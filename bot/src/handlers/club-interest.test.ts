import assert from "node:assert/strict";
import test from "node:test";
import { type AuthContext } from "../middlewares/auth.js";
import { clubEventRepository } from "../repositories/club-event.repository.js";
import { CLUB_SALES_OPENS_AT, CLUB_SALES_CLOSES_AT, CLUB_SALES_OFFER_EVENT } from "../messages/club-sales.js";
import { startHandler } from "./start.js";
import { clubInterestRepository } from "../repositories/club-interest.repository.js";
import {
  AVITO_GUIDE_TEXT,
  CLUB_AVITO_GUIDE_ACTION,
  WAITLIST_CONFIRMATION_TEXT,
  avitoGuideHandler,
  waitlistHandler,
} from "./club-interest.js";

test("waitlist confirmation preserves the original message and offers the Avito guide below", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: CLUB_SALES_CLOSES_AT.getTime() + 1 });
  const originalRecordWaitlisted = clubInterestRepository.recordWaitlisted;
  clubInterestRepository.recordWaitlisted = async () => {};
  t.after(() => {
    clubInterestRepository.recordWaitlisted = originalRecordWaitlisted;
  });

  let callbackAnswered = false;
  let editedReplyMarkup: unknown;
  let replyText = "";
  let replyExtra: unknown;

  const ctx = {
    answerCbQuery: async () => {
      callbackAnswered = true;
    },
    dbUser: { id: 1 },
    editMessageReplyMarkup: async (replyMarkup: unknown) => {
      editedReplyMarkup = replyMarkup;
    },
    reply: async (text: string, extra: unknown) => {
      replyText = text;
      replyExtra = extra;
    },
    isClubMember: false,
  } as unknown as AuthContext;

  await waitlistHandler(ctx);

  assert.equal(callbackAnswered, true);
  assert.deepEqual(editedReplyMarkup, { inline_keyboard: [] });
  assert.equal(replyText, WAITLIST_CONFIRMATION_TEXT);
  assert.doesNotMatch(replyText, /<b>Он обязательно сообщит/);
  assert.equal(
    replyText.replaceAll("<b>", "").replaceAll("</b>", ""),
    [
      "Спасибо! Бот всё записал ✏️",
      "Он обязательно сообщит, как только откроется окно продаж.",
      "",
      "А пока лови БОНУС – методичку нашего клуба «Все фишки Авито»👋",
    ].join("\n"),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(replyExtra)), {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          {
            callback_data: CLUB_AVITO_GUIDE_ACTION,
            hide: false,
            text: "Получить",
          },
        ],
      ],
    },
  });
});

test("a guest can start again or use an old waitlist button during sales; closing restores the list", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: CLUB_SALES_OPENS_AT.getTime() - 1 });
  t.mock.method(clubInterestRepository, "recordOpened", async () => {});
  const waitlisted = t.mock.method(clubInterestRepository, "recordWaitlisted", async () => {});
  const recorded = t.mock.method(clubEventRepository, "createIfNotExists", async () => null);
  const offers: string[] = [];
  const replies: string[] = [];
  const ctx = {
    chat: { id: 321 }, dbUser: { id: 5, telegramId: 321n, role: "USER" }, isClubMember: false,
    reply: async (text: string) => { replies.push(text); },
    telegram: { callApi: async (method: string, data: { rich_message: { markdown: string } }) => {
      assert.equal(method, "sendRichMessage");
      offers.push(data.rich_message.markdown);
    } },
    answerCbQuery: async () => {},
    editMessageReplyMarkup: async () => {},
  } as unknown as AuthContext;
  await startHandler(ctx);
  assert.match(replies[0], /Сейчас вход закрыт/);
  t.mock.timers.tick(1);
  await startHandler(ctx);
  await waitlistHandler(ctx);
  assert.equal(waitlisted.mock.callCount(), 0);
  assert.equal(offers.length, 2);
  for (const text of offers) {
    assert.match(text, /startapp=club_a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8/);
    assert.doesNotMatch(text, /Сейчас вход закрыт/);
  }
  const [first, again] = recorded.mock.calls.map((call) => call.arguments[0]);
  assert.ok(first && again);
  assert.equal(first.dedupeKey, again.dedupeKey);
  assert.equal(first.eventType, CLUB_SALES_OFFER_EVENT);
  assert.equal(first.targetUserTelegramId, 321n);
  ctx.isClubMember = true;
  await startHandler(ctx);
  assert.match(replies[1], /Добро пожаловать/);
  ctx.isClubMember = false;
  t.mock.timers.setTime(CLUB_SALES_CLOSES_AT.getTime() + 1);
  await startHandler(ctx);
  assert.match(replies[2], /Сейчас вход закрыт/);
  assert.equal(offers.length, 2);
  assert.equal(recorded.mock.callCount(), 2);
});

test("Telegram delivery failure does not add anyone to the sales report", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: CLUB_SALES_OPENS_AT.getTime() });
  t.mock.method(clubInterestRepository, "recordOpened", async () => {});
  const recorded = t.mock.method(clubEventRepository, "createIfNotExists", async () => null);
  const ctx = {
    chat: { id: 321 }, dbUser: { id: 5, telegramId: 321n }, isClubMember: false,
    telegram: { callApi: async () => { throw new Error("unavailable"); } },
  } as unknown as AuthContext;
  await assert.rejects(startHandler(ctx), /unavailable/);
  assert.equal(recorded.mock.callCount(), 0);
});

test("club member keeps the original message and gets the status below", async () => {
  let callbackAnswered = false;
  let editedReplyMarkup: unknown;
  let replyText = "";

  const ctx = {
    answerCbQuery: async () => {
      callbackAnswered = true;
    },
    dbUser: { id: 1 },
    editMessageReplyMarkup: async (replyMarkup: unknown) => {
      editedReplyMarkup = replyMarkup;
    },
    reply: async (text: string) => {
      replyText = text;
    },
    isClubMember: true,
  } as unknown as AuthContext;

  await waitlistHandler(ctx);

  assert.equal(callbackAnswered, true);
  assert.deepEqual(editedReplyMarkup, { inline_keyboard: [] });
  assert.equal(replyText, "Вы уже участник клуба.");
});

test("Avito guide is sent as a separate linked message", async () => {
  let callbackAnswered = false;
  let replyText = "";
  let replyExtra: unknown;

  const ctx = {
    answerCbQuery: async () => {
      callbackAnswered = true;
    },
    reply: async (text: string, extra: unknown) => {
      replyText = text;
      replyExtra = extra;
    },
  } as unknown as AuthContext;

  await avitoGuideHandler(ctx);

  assert.equal(callbackAnswered, true);
  assert.equal(replyText, AVITO_GUIDE_TEXT);
  assert.deepEqual(replyExtra, {
    link_preview_options: { is_disabled: true },
    parse_mode: "HTML",
  });
  assert.ok(replyText.length <= 4096);
  assert.equal((replyText.match(/https:\/\/teletype\.in\/@mozhno_club\//g) ?? []).length, 5);
  assert.match(replyText, /^<b>Авито: .*🔥<\/b>/);

  for (const path of [
    "avito_denezh_trenazher",
    "avito_item_card",
    "avito_item_price",
    "avito_dostavka",
    "avito_challenge",
  ]) {
    assert.match(replyText, new RegExp(`https://teletype\\.in/@mozhno_club/${path}`));
  }
});
