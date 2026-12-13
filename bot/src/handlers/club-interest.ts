import { Markup } from "telegraf";
import {
  CLUB_SALES_OFFER_EVENT,
  CLUB_SALES_OPENS_AT,
  CLUB_SALES_WAITLIST_MARKDOWN,
  isClubSalesOpen,
} from "../messages/club-sales.js";
import { type AuthContext } from "../middlewares/auth.js";
import { clubEventRepository } from "../repositories/club-event.repository.js";
import { clubInterestRepository } from "../repositories/club-interest.repository.js";

export const CLUB_WAITLIST_ACTION = "club_waitlist_join";
export const CLUB_AVITO_GUIDE_ACTION = "club_avito_guide";

export const WAITLIST_CONFIRMATION_TEXT = [
  "Спасибо! Бот всё записал ✏️",
  "Он обязательно сообщит, как только откроется окно продаж.",
  "",
  "<b>А пока лови БОНУС – методичку нашего клуба «Все фишки Авито»👋</b>",
].join("\n");

export const AVITO_GUIDE_TEXT = [
  "<b>Авито: стряхиваем пыль с приложения и достаем деньги из шкафов🔥</b>",
  "",
  "ИИ проглотил ВСЕ наши сообщения из раздела клуба «АВИТО: магия расхламления», и собрал всё самое полезное в одном месте👌",
  "",
  "Получилась небольшая, но ёмкая инструкция по применению, ибо Авито - это не просто «продать старый утюг и бигуди бабушки»😁",
  "",
  "Теперь это целая социальная сеть, со своими алгоритмами, и с его помощью МОЖНО:",
  "",
  "◦ освободить дома место и выдохнуть;",
  "◦ заработать на том, что давно лежит без дела;",
  "◦ пополнить копилку, Сейв, ОФЗ или любую другую инвест-цель🔥",
  "◦ перестать смотреть на вещи как на хлам, и начать видеть в них маленькие активы☺️",
  "◦ потренировать насмотренность, ценообразование и продажи",
  "",
  "Итак, методичка «Все фишки Авито»:",
  "",
  "◦ <a href=\"https://teletype.in/@mozhno_club/avito_denezh_trenazher\">Как превратить Авито в денежный тренажер</a>",
  "◦ <a href=\"https://teletype.in/@mozhno_club/avito_item_card\">Как оформить объявление, чтобы его заметили</a>",
  "◦ <a href=\"https://teletype.in/@mozhno_club/avito_item_price\">Как ставить цену и не продешевить</a>",
  "◦ <a href=\"https://teletype.in/@mozhno_club/avito_dostavka\">Доставка, упаковка и частые затыки</a>",
  "◦ <a href=\"https://teletype.in/@mozhno_club/avito_challenge\">Челлендж «1 объявление в день»</a>",
  "",
  "В общем, кто еще не выкладывает объявления - пора))",
  "",
  "Деньги на цели сами себя не заработают 😁",
].join("\n");

export async function sendSalesOfferIfOpen(ctx: AuthContext, markdown: string): Promise<boolean> {
  const occurredAt = new Date();
  if (ctx.isClubMember || !isClubSalesOpen(occurredAt)) return false;

  await ctx.telegram.callApi("sendRichMessage" as never, {
    chat_id: ctx.chat!.id,
    rich_message: { markdown },
  } as never);
  // A returning visitor may have opened the bot months before this sale.
  await clubEventRepository.createIfNotExists({
    dedupeKey: `${CLUB_SALES_OFFER_EVENT}:${CLUB_SALES_OPENS_AT.toISOString()}:${ctx.dbUser.telegramId}`,
    eventType: CLUB_SALES_OFFER_EVENT,
    targetUserTelegramId: ctx.dbUser.telegramId,
    occurredAt,
  });
  return true;
}

export async function waitlistHandler(ctx: AuthContext): Promise<void> {
  await ctx.answerCbQuery();

  if (ctx.isClubMember) {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    await ctx.reply("Вы уже участник клуба.");
    return;
  }

  if (await sendSalesOfferIfOpen(ctx, CLUB_SALES_WAITLIST_MARKDOWN)) {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    return;
  }
  await clubInterestRepository.recordWaitlisted(ctx.dbUser.id);
  await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
  await ctx.reply(
    WAITLIST_CONFIRMATION_TEXT,
    {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        Markup.button.callback("Получить", CLUB_AVITO_GUIDE_ACTION),
      ]),
    },
  );
}

export async function avitoGuideHandler(ctx: AuthContext): Promise<void> {
  await ctx.answerCbQuery();
  await ctx.reply(AVITO_GUIDE_TEXT, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
}
