import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Context, type MiddlewareFn } from "telegraf";
import type { AuthContext } from "./auth.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { clubEventRepository } from "../repositories/club-event.repository.js";
import {
  sendClubniOnboardingVideo1,
  sendClubniOnboardingVideo2,
} from "../services/clubni-onboarding-media.service.js";
import {
  CLUBNI_ONBOARDING_NEXT_PREFIX,
  CLUBNI_ONBOARDING_QUESTION,
  CLUBNI_ONBOARDING_START_PREFIX,
  CLUBNI_PAYMENT_WELCOME_TEXT,
  accessInviteUrl,
  approveClubniAccessJoinRequest,
  createClubniAccessInvite,
  clubniAccessJoinDecision,
  clubniAccessInviteTarget,
  deliverClubniPaymentWelcome,
  findLatestClubniPayment,
  finishClubniOnboarding,
  parseClubniPaymentCommand,
  saveClubniOnboardingAnswer,
  sendOrResumeClubniOnboarding,
  startClubniOnboarding,
  type ClubniPaymentEvent,
} from "../services/clubni-payment.service.js";

const VIDEO_1_PATH = fileURLToPath(
  new URL("../../assets/clubni-onboarding/video-1.mp4", import.meta.url),
);
const VIDEO_2_PATH = fileURLToPath(
  new URL("../../assets/clubni-onboarding/video-2.mp4", import.meta.url),
);
const VIDEO_1_TRANSCRIPT = readFileSync(
  fileURLToPath(new URL("../../assets/clubni-onboarding/video-1-transcript.txt", import.meta.url)),
  "utf8",
);
const VIDEO_2_TRANSCRIPT = readFileSync(
  fileURLToPath(new URL("../../assets/clubni-onboarding/video-2-transcript.txt", import.meta.url)),
  "utf8",
);
const CLUBNI_ONBOARDING_FINAL_POST_CHAT_ID = 301474421;
const CLUBNI_ONBOARDING_FINAL_POST_MESSAGE_ID = 4213;

const ACCESS_UNAVAILABLE = "Не удалось проверить подписку в Clubni. Попробуй ещё раз чуть позже.";
const ACCESS_ENDED = "Сейчас нет действующей подписки. Нажми /start, чтобы узнать, как вступить в клуб.";

// Payment events identify the subscription. They never establish current access.
async function checkClubniAccess(event: ClubniPaymentEvent): Promise<boolean | null> {
  try {
    const { enabled, url, token } = config.clubniSalesReport;
    if (!enabled) throw new Error("Clubni integration is not configured");
    const { clubId, telegramUserId, subscriptionId } = event;
    const response = await fetch(new URL("/internal/club-access", url), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ clubId, telegramUserId, subscriptionId }),
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Clubni returned ${response.status}`);
    const body = await response.json() as { allowed?: unknown } | null;
    if (typeof body?.allowed !== "boolean") throw new Error("Invalid Clubni access response");
    return body.allowed;
  } catch (error) {
    logger.error("Clubni subscription check failed", {
      error: error instanceof Error ? error.message : "Unknown error",
    });
    return null;
  }
}

async function canContinueOnboarding(ctx: Context, event: ClubniPaymentEvent): Promise<boolean> {
  const allowed = await checkClubniAccess(event);
  if (allowed === true) return true;
  await ctx.reply(allowed === null ? ACCESS_UNAVAILABLE : ACCESS_ENDED);
  return false;
}

function isPrivateHumanUpdate(ctx: Context): boolean {
  return Boolean(
    ctx.from &&
    !ctx.from.is_bot &&
    ctx.chat?.type === "private" &&
    (ctx.updateType === "message" || ctx.updateType === "callback_query"),
  );
}

async function sendIntro(ctx: Context, event: ClubniPaymentEvent): Promise<void> {
  await ctx.telegram.sendMessage(event.telegramUserId, CLUBNI_PAYMENT_WELCOME_TEXT, {
    reply_markup: {
      inline_keyboard: [[{
        text: "Начать знакомство",
        callback_data: `${CLUBNI_ONBOARDING_START_PREFIX}${event.subscriptionId}`,
      }]],
    },
  });
}

async function sendVideo1(ctx: Context, event: ClubniPaymentEvent): Promise<void> {
  await sendClubniOnboardingVideo1(
    ctx.telegram,
    event.telegramUserId,
    VIDEO_1_PATH,
    VIDEO_1_TRANSCRIPT,
    CLUBNI_ONBOARDING_QUESTION,
  );
}

async function sendQuestionReminder(
  ctx: Context,
  event: ClubniPaymentEvent,
): Promise<void> {
  await ctx.telegram.sendMessage(
    event.telegramUserId,
    `${CLUBNI_ONBOARDING_QUESTION}\n\nНапиши ответ одним сообщением.`,
  );
}

async function sendVideo2(ctx: Context, event: ClubniPaymentEvent): Promise<void> {
  await sendClubniOnboardingVideo2(
    ctx.telegram,
    event.telegramUserId,
    VIDEO_2_PATH,
    VIDEO_2_TRANSCRIPT,
    `${CLUBNI_ONBOARDING_NEXT_PREFIX}${event.subscriptionId}`,
  );
}

async function createPersonalInvite(
  ctx: Context,
  event: ClubniPaymentEvent,
): Promise<string> {
  return createClubniAccessInvite(
    ctx.telegram,
    config.clubGroupId,
    event.telegramUserId,
  );
}

async function sendFinal(
  ctx: Context,
  event: ClubniPaymentEvent,
  inviteUrl: string,
): Promise<void> {
  await ctx.telegram.copyMessage(
    event.telegramUserId,
    CLUBNI_ONBOARDING_FINAL_POST_CHAT_ID,
    CLUBNI_ONBOARDING_FINAL_POST_MESSAGE_ID,
    {
      reply_markup: {
        inline_keyboard: [[{
          text: "Вступить в клуб",
          url: inviteUrl,
        }]],
      },
    },
  );
}

async function reportFinalPostError(
  ctx: Context,
  event: ClubniPaymentEvent,
  error: unknown,
): Promise<void> {
  logger.error("Failed to send Clubni onboarding final post", {
    subscriptionId: event.subscriptionId,
    targetTelegramUserId: event.telegramUserId,
    error: error instanceof Error ? error.message : String(error),
  });
  await ctx.telegram.sendMessage(
    event.telegramUserId,
    "Не удалось отправить финальный пост. Попробуй ещё раз позже.",
  );
}

// Only run for guests after authMiddleware has checked Telegram membership.
export async function resumeClubniOnStart(ctx: AuthContext): Promise<boolean> {
  if (!config.clubniPayment.enabled || !ctx.from || !isPrivateHumanUpdate(ctx)) return false;
  const event = await findLatestClubniPayment(
    ctx.from.id,
    config.clubniPayment.clubId,
    clubEventRepository,
  );
  if (!event) return false;
  const allowed = await checkClubniAccess(event);
  if (allowed === false) return false;
  if (allowed === null) {
    await ctx.reply(ACCESS_UNAVAILABLE);
    return true;
  }
  try {
    const state = await sendOrResumeClubniOnboarding(event, clubEventRepository, {
      sendIntro: (payment) => sendIntro(ctx, payment),
      sendQuestionReminder: (payment) => sendQuestionReminder(ctx, payment),
      sendVideo2: (payment) => sendVideo2(ctx, payment),
      createInvite: (payment) => createPersonalInvite(ctx, payment),
      sendFinal: (payment, inviteUrl) => sendFinal(ctx, payment, inviteUrl),
    });
    if (state === "final") {
      const url = await accessInviteUrl(clubEventRepository, event, ctx.dbUser.joinedAt)
        ?? await createPersonalInvite(ctx, event);
      await ctx.reply("Твоя подписка действует. Нажми кнопку, чтобы вступить в клуб.", {
        reply_markup: { inline_keyboard: [[{ text: "Вступить в клуб", url }]] },
      });
    }
  } catch (error) {
    await reportFinalPostError(ctx, event, error);
  }
  return true;
}

export function clubniPaymentMiddleware(): MiddlewareFn<Context> {
  return async (ctx, next) => {
    if (!config.clubniPayment.enabled || config.clubniPayment.sourceBotTelegramId === null) {
      return next();
    }

    if ("chat_join_request" in ctx.update) {
      const request = ctx.update.chat_join_request;
      const targetTelegramUserId = clubniAccessInviteTarget(
        request.invite_link?.name,
      );
      const decision = clubniAccessJoinDecision(
        request.invite_link?.name,
        request.from.id,
      );
      if (
        String(request.chat.id) === config.clubGroupId &&
        targetTelegramUserId !== null &&
        decision !== "ignore"
      ) {
        const payment = decision === "approve"
          ? await findLatestClubniPayment(request.from.id, config.clubniPayment.clubId, clubEventRepository)
          : null;
        const allowed = payment ? await checkClubniAccess(payment) : false;
        if (allowed === null) {
          logger.warn("Clubni join request left pending because access could not be checked");
          return;
        }
        if (allowed) {
          await approveClubniAccessJoinRequest(
            ctx.telegram,
            config.clubGroupId,
            request.from.id,
            request.invite_link!.invite_link,
          );
        } else {
          await ctx.telegram.declineChatJoinRequest(
            config.clubGroupId,
            request.from.id,
          );
        }
        logger.info("Clubni group join request processed", {
          targetTelegramUserId,
          requesterTelegramUserId: request.from.id,
          approved: allowed,
        });
        return next();
      }
    }

    const trustedClubniBot =
      ctx.from?.is_bot &&
      BigInt(ctx.from.id) === config.clubniPayment.sourceBotTelegramId &&
      ctx.chat?.type === "private" &&
      ctx.message &&
      "text" in ctx.message;

    if (trustedClubniBot) {
      if (/^\/clubni_probe(?:\s|$)/.test(ctx.message.text)) {
        logger.info("Clubni bot-to-bot probe received", {
          sourceBotTelegramId: ctx.from.id,
        });
        return;
      }
      if (!ctx.message.text.startsWith("/clubni_payment")) return next();

      const event = parseClubniPaymentCommand(ctx.message.text);
      if (!event) {
        logger.warn("Invalid Clubni payment event ignored", {
          sourceBotTelegramId: ctx.from.id,
        });
        return;
      }

      const result = await deliverClubniPaymentWelcome(
        event,
        config.clubniPayment.clubId,
        {
          repository: clubEventRepository,
          sendIntro: async (payment) => {
            if (await checkClubniAccess(payment) !== true) {
              throw new Error("Clubni access not confirmed");
            }
            await sendIntro(ctx, payment);
          },
        },
      );
      logger.info("Clubni payment event processed", {
        result,
        eventId: event.eventId,
        subscriptionId: event.subscriptionId,
        targetTelegramUserId: event.telegramUserId,
      });
      return;
    }

    if (!isPrivateHumanUpdate(ctx) || !ctx.from) return next();
    const message = ctx.message;
    if (message && "text" in message && message.text.startsWith("/")) return next();
    const event = await findLatestClubniPayment(
      ctx.from.id,
      config.clubniPayment.clubId,
      clubEventRepository,
    );
    if (!event) return next();

    const callbackQuery = ctx.callbackQuery;
    if (callbackQuery && "data" in callbackQuery) {
      if (
        callbackQuery.data ===
        `${CLUBNI_ONBOARDING_START_PREFIX}${event.subscriptionId}`
      ) {
        await ctx.answerCbQuery();
        if (!await canContinueOnboarding(ctx, event)) return;
        await startClubniOnboarding(
          event,
          clubEventRepository,
          (payment) => sendVideo1(ctx, payment),
        );
        return;
      }
      if (
        callbackQuery.data ===
        `${CLUBNI_ONBOARDING_NEXT_PREFIX}${event.subscriptionId}`
      ) {
        await ctx.answerCbQuery();
        if (!await canContinueOnboarding(ctx, event)) return;
        try {
          await finishClubniOnboarding(
            event,
            clubEventRepository,
            (payment) => createPersonalInvite(ctx, payment),
            (payment, inviteUrl) => sendFinal(ctx, payment, inviteUrl),
          );
        } catch (error) {
          await reportFinalPostError(ctx, event, error);
        }
        return;
      }
    }

    if (message && "text" in message) {
      const result = await saveClubniOnboardingAnswer(
        event,
        message.text,
        clubEventRepository,
        (payment) => sendVideo2(ctx, payment),
        () => canContinueOnboarding(ctx, event),
      );
      if (result !== "not_awaiting") return;
    }

    return next();
  };
}
