import assert from "node:assert/strict";
import test from "node:test";
import type { ClubEvent } from "@prisma/client";
import { config } from "./config.js";
import { startHandler } from "./handlers/start.js";
import { CLUB_SALES_OPENS_AT, CLUB_SALES_CLOSES_AT } from "./messages/club-sales.js";
import { authMiddleware, type AuthContext } from "./middlewares/auth.js";
import { clubniPaymentMiddleware } from "./middlewares/clubni-payment.js";
import { botSettingRepository } from "./repositories/bot-setting.repository.js";
import { clubEventRepository } from "./repositories/club-event.repository.js";
import { clubInterestRepository } from "./repositories/club-interest.repository.js";
import { userRepository } from "./repositories/user.repository.js";
import {
  CLUBNI_ONBOARDING_NEXT_PREFIX,
  CLUBNI_ONBOARDING_START_PREFIX,
  CLUBNI_PAYMENT_WELCOME_TEXT,
  approveClubniAccessJoinRequest,
  clubniAccessInviteName,
  createClubniAccessInvite,
  clubniAccessJoinDecision,
  clubniAccessInviteTarget,
  clubniOnboardingState,
  deliverClubniPaymentWelcome,
  findLatestClubniPayment,
  finishClubniOnboarding,
  parseClubniPaymentCommand,
  saveClubniOnboardingAnswer,
  sendOrResumeClubniOnboarding,
  startClubniOnboarding,
  type ClubniPaymentEvent,
} from "./services/clubni-payment.service.js";
import type { ClubEventInput } from "./repositories/club-event.repository.js";

const payment = {
  eventId: "robokassa:connection:42",
  eventType: "subscription.activated" as const,
  clubId: "a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8",
  clubName: "Клуб «МОЖНО»🔥",
  subscriptionId: "11111111-1111-4111-8111-111111111111",
  telegramUserId: 301474421,
  paidAt: "2026-10-09T10:00:00.000Z",
  inviteUrl: null,
};

class MemoryClubEventRepository {
  private sequence = 0;
  readonly events: ClubEvent[] = [];

  async createIfNotExists(input: ClubEventInput): Promise<ClubEvent | null> {
    if (this.events.some((event) => event.dedupeKey === input.dedupeKey)) {
      return null;
    }
    const event: ClubEvent = {
      id: ++this.sequence,
      telegramUpdateId: input.telegramUpdateId ?? null,
      dedupeKey: input.dedupeKey,
      eventType: input.eventType,
      chatTelegramId: input.chatTelegramId ?? null,
      telegramMessageThreadId: input.telegramMessageThreadId ?? null,
      userTelegramId: input.userTelegramId ?? null,
      messageTelegramId: input.messageTelegramId ?? null,
      targetUserTelegramId: input.targetUserTelegramId ?? null,
      targetMessageTelegramId: input.targetMessageTelegramId ?? null,
      occurredAt: input.occurredAt,
      payload: (input.payload ?? null) as ClubEvent["payload"],
      createdAt: new Date(),
    };
    this.events.push(event);
    return event;
  }

  async findByDedupeKey(dedupeKey: string): Promise<ClubEvent | null> {
    return this.events.find((event) => event.dedupeKey === dedupeKey) ?? null;
  }

  async findLatestForTarget(
    eventType: string,
    targetUserTelegramId: bigint,
  ): Promise<ClubEvent | null> {
    return [...this.events]
      .filter((event) =>
        event.eventType === eventType &&
        event.targetUserTelegramId === targetUserTelegramId
      )
      .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())[0] ?? null;
  }
}

test("decodes a valid Clubni payment command without a Clubni invite", () => {
  const encoded = Buffer.from(JSON.stringify(payment), "utf8").toString("base64url");
  assert.deepEqual(parseClubniPaymentCommand(`/clubni_payment ${encoded}`), payment);
  assert.equal(parseClubniPaymentCommand("/clubni_payment invalid"), null);
});

test("binds a Clubni join-request link name to one Telegram user", () => {
  assert.equal(clubniAccessInviteName(301474421), "Clubni 301474421");
  assert.equal(clubniAccessInviteTarget("Clubni 301474421"), 301474421);
  assert.equal(clubniAccessInviteTarget("Clubni 301474422"), 301474422);
  assert.equal(clubniAccessInviteTarget("Other 301474421"), null);
  assert.equal(clubniAccessInviteTarget("Clubni invalid"), null);
  assert.equal(clubniAccessJoinDecision("Clubni 301474421", 301474421), "approve");
  assert.equal(clubniAccessJoinDecision("Clubni 301474421", 301474422), "decline");
  assert.equal(clubniAccessJoinDecision("Other 301474421", 301474421), "ignore");
});

test("unbans a returning member before creating the personal invite", async () => {
  const calls: Array<{ method: string; payload: unknown }> = [];
  const inviteUrl = await createClubniAccessInvite(
    {
      async unbanChatMember(chatId, userId, extra) {
        calls.push({ method: "unban", payload: { chatId, userId, extra } });
      },
      async createChatInviteLink(chatId, extra) {
        calls.push({ method: "invite", payload: { chatId, extra } });
        return { invite_link: "https://t.me/+personal" };
      },
    },
    "-1001234567890",
    301474421,
  );

  assert.equal(inviteUrl, "https://t.me/+personal");
  assert.deepEqual(calls, [
    {
      method: "unban",
      payload: {
        chatId: "-1001234567890",
        userId: 301474421,
        extra: { only_if_banned: true },
      },
    },
    {
      method: "invite",
      payload: {
        chatId: "-1001234567890",
        extra: {
          name: "Clubni 301474421",
          creates_join_request: true,
        },
      },
    },
  ]);
});

test("revokes a personal invite after approving its intended member", async () => {
  const calls: Array<{ method: string; payload: unknown }> = [];
  await approveClubniAccessJoinRequest(
    {
      async approveChatJoinRequest(chatId, userId) {
        calls.push({ method: "approve", payload: { chatId, userId } });
      },
      async revokeChatInviteLink(chatId, inviteLink) {
        calls.push({ method: "revoke", payload: { chatId, inviteLink } });
      },
    },
    "-1001234567890",
    301474421,
    "https://t.me/+personal",
  );

  assert.deepEqual(calls, [
    {
      method: "approve",
      payload: { chatId: "-1001234567890", userId: 301474421 },
    },
    {
      method: "revoke",
      payload: {
        chatId: "-1001234567890",
        inviteLink: "https://t.me/+personal",
      },
    },
  ]);
});

test("records the payment and delivers the intro only once", async () => {
  const repository = new MemoryClubEventRepository();
  const sent: string[] = [];
  const dependencies = {
    repository,
    async sendIntro() {
      sent.push(CLUBNI_PAYMENT_WELCOME_TEXT);
    },
  };

  assert.equal(
    await deliverClubniPaymentWelcome(payment, payment.clubId, dependencies),
    "delivered",
  );
  assert.equal(
    await deliverClubniPaymentWelcome(payment, payment.clubId, dependencies),
    "duplicate",
  );
  assert.deepEqual(sent, [CLUBNI_PAYMENT_WELCOME_TEXT]);
  assert.deepEqual(
    await findLatestClubniPayment(
      payment.telegramUserId,
      payment.clubId,
      repository,
    ),
    payment,
  );
});

test("keeps a trusted payment pending when the user has not started the bot", async () => {
  const repository = new MemoryClubEventRepository();
  assert.equal(
    await deliverClubniPaymentWelcome(payment, payment.clubId, {
      repository,
      async sendIntro() {
        throw new Error("bot was blocked");
      },
    }),
    "pending",
  );
  assert.deepEqual(
    await findLatestClubniPayment(
      payment.telegramUserId,
      payment.clubId,
      repository,
    ),
    payment,
  );
  assert.equal(await clubniOnboardingState(payment, repository), "payment");
});

test("ignores a payment for another club", async () => {
  const repository = new MemoryClubEventRepository();
  let called = false;
  const result = await deliverClubniPaymentWelcome(
    payment,
    "22222222-2222-4222-8222-222222222222",
    {
      repository,
      async sendIntro() {
        called = true;
      },
    },
  );
  assert.equal(result, "wrong_club");
  assert.equal(called, false);
  assert.equal(repository.events.length, 0);
});

test("runs video, answer, video and final post in order and stores the answer", async () => {
  const repository = new MemoryClubEventRepository();
  await deliverClubniPaymentWelcome(payment, payment.clubId, {
    repository,
    async sendIntro() {},
  });

  const delivered: string[] = [];
  assert.equal(
    await startClubniOnboarding(payment, repository, async () => {
      delivered.push("video1");
    }),
    "started",
  );
  assert.equal(
    await startClubniOnboarding(payment, repository, async () => {
      delivered.push("unexpected-video1");
    }),
    "duplicate",
  );
  assert.equal(
    await saveClubniOnboardingAnswer(
      payment,
      "  Хочу системно развивать свой проект  ",
      repository,
      async () => {
        delivered.push("video2");
      },
      async () => true,
    ),
    "saved",
  );
  assert.equal(
    await finishClubniOnboarding(
      payment,
      repository,
      async () => "https://t.me/+custom-bot-invite",
      async (_event, inviteUrl) => {
        assert.equal(inviteUrl, "https://t.me/+custom-bot-invite");
        delivered.push("final");
      },
    ),
    "finished",
  );

  assert.deepEqual(delivered, ["video1", "video2", "final"]);
  assert.equal(await clubniOnboardingState(payment, repository), "final");
  const answer = repository.events.find(
    (event) => event.eventType === "clubni_onboarding_answer",
  );
  assert.deepEqual(answer?.payload, {
    clubId: payment.clubId,
    subscriptionId: payment.subscriptionId,
    answer: "Хочу системно развивать свой проект",
  });
  const access = repository.events.find(
    (event) => event.eventType === "clubni_onboarding_access",
  );
  assert.deepEqual(access?.payload, {
    clubId: payment.clubId,
    subscriptionId: payment.subscriptionId,
    inviteUrl: "https://t.me/+custom-bot-invite",
  });
});

test("does not accept an answer before the first video or finish before the second", async () => {
  const repository = new MemoryClubEventRepository();
  await deliverClubniPaymentWelcome(payment, payment.clubId, {
    repository,
    async sendIntro() {},
  });
  assert.equal(
    await saveClubniOnboardingAnswer(payment, "Ответ", repository, async () => {}, async () => true),
    "not_awaiting",
  );
  assert.equal(
    await finishClubniOnboarding(
      payment,
      repository,
      async () => "https://t.me/+unused",
      async () => {},
    ),
    "not_ready",
  );
});

test("does not resend the final step when completed onboarding is resumed", async () => {
  const repository = new MemoryClubEventRepository();
  await deliverClubniPaymentWelcome(payment, payment.clubId, {
    repository,
    async sendIntro() {},
  });
  await startClubniOnboarding(payment, repository, async () => {});
  await saveClubniOnboardingAnswer(payment, "Ответ", repository, async () => {}, async () => true);

  const delivered: string[] = [];
  let createdInvites = 0;
  const createInvite = async () => {
    createdInvites += 1;
    return "https://t.me/+custom-bot-invite";
  };
  const sendFinal = async (_event: ClubniPaymentEvent, inviteUrl: string) => {
    delivered.push(inviteUrl);
  };

  assert.equal(
    await finishClubniOnboarding(
      payment,
      repository,
      createInvite,
      sendFinal,
    ),
    "finished",
  );
  assert.equal(
    await sendOrResumeClubniOnboarding(payment, repository, {
      sendIntro: async () => {},
      sendQuestionReminder: async () => {},
      sendVideo2: async () => {},
      createInvite,
      sendFinal,
    }),
    "final",
  );
  assert.deepEqual(delivered, ["https://t.me/+custom-bot-invite"]);
  assert.equal(
    await finishClubniOnboarding(
      payment,
      repository,
      createInvite,
      sendFinal,
    ),
    "duplicate",
  );
  assert.equal(createdInvites, 1);
  assert.deepEqual(delivered, ["https://t.me/+custom-bot-invite"]);
});

test("start checks Telegram first and only lets guests with current subscriptions continue onboarding", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: CLUB_SALES_OPENS_AT.getTime() });
  const previous = { clubniPayment: config.clubniPayment, clubniSalesReport: config.clubniSalesReport };
  t.after(() => { Object.assign(config, previous); });
  Object.assign(config, {
    clubniPayment: { enabled: true, clubId: payment.clubId, sourceBotTelegramId: 123n },
    clubniSalesReport: { enabled: true, url: "https://clubni.test/internal/sales-funnel", token: "test" },
  });
  const repository = new MemoryClubEventRepository();
  for (const key of ["findLatestForTarget", "findByDedupeKey", "createIfNotExists"] as const) {
    t.mock.method(clubEventRepository, key, repository[key].bind(repository));
  }
  const user = { id: 1, telegramId: BigInt(payment.telegramUserId), role: "USER", joinedAt: null as Date | null };
  t.mock.method(userRepository, "findByTelegramId", async () => user);
  t.mock.method(userRepository, "upsert", async () => user);
  t.mock.method(botSettingRepository, "getString", async () => null);
  const opened = t.mock.method(clubInterestRepository, "recordOpened", async () => {});
  const log: string[] = [];
  let access: boolean | "error" | "invalid" = false;
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(String(url), "https://clubni.test/internal/club-access");
    assert.equal(options.method, "POST");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer test");
    assert.deepEqual(JSON.parse(String(options.body)), {
      clubId: payment.clubId, subscriptionId: payment.subscriptionId, telegramUserId: payment.telegramUserId,
    });
    log.push("check");
    if (access === "error") throw new Error("offline");
    return Response.json({ allowed: access });
  });
  const invite = "https://t.me/+private";
  let memberStatus = "member";
  let membershipChecks = 0;
  const telegram = {
    getChatMember: async () => {
      membershipChecks++;
      if (memberStatus === "error") throw new Error("Telegram unavailable");
      return { status: memberStatus, is_member: memberStatus === "restricted" };
    },
    callApi: async (method: string) => log.push(method),
    sendMessage: async (_id: number, text: string) => log.push(text),
    sendVideo: async () => log.push("video"),
    unbanChatMember: async () => log.push("unban"),
    createChatInviteLink: async () => { log.push("invite"); return { invite_link: invite }; },
    copyMessage: async () => log.push("post"),
    approveChatJoinRequest: async () => log.push("approve"),
    declineChatJoinRequest: async () => log.push("decline"),
    revokeChatInviteLink: async () => log.push("revoke"),
  };
  const run = async (input: string, requester = payment.telegramUserId) => {
    log.length = 0;
    const callback = input.startsWith("clubni_onboarding:");
    const ctx = {
      state: {}, telegram, from: { id: requester, is_bot: false },
      chat: { type: "private", id: requester },
      updateType: callback ? "callback_query" : "message",
      message: callback ? undefined : { text: input },
      callbackQuery: callback ? { data: input } : undefined,
      answerCbQuery: async () => {},
      reply: async (text: string, extra?: { reply_markup?: { inline_keyboard: { url?: string }[][] } }) => {
        log.push(extra?.reply_markup?.inline_keyboard[0][0].url ?? text);
      },
      update: input === "join" ? { chat_join_request: {
        chat: { id: config.clubGroupId }, from: { id: requester },
        invite_link: { name: clubniAccessInviteName(payment.telegramUserId), invite_link: invite },
      } } : {},
    } as unknown as AuthContext;
    const before = membershipChecks;
    await clubniPaymentMiddleware()(ctx, async () => {
      if (input.startsWith("/start")) await authMiddleware()(ctx, () => startHandler(ctx));
    });
    assert.equal(membershipChecks - before, input.startsWith("/start") ? 1 : 0);
    return [...log];
  };
  const start = CLUBNI_ONBOARDING_START_PREFIX + payment.subscriptionId;
  const next = CLUBNI_ONBOARDING_NEXT_PREFIX + payment.subscriptionId;
  assert.deepEqual(await run("join"), ["decline"]);
  const memberMenu = await run("/start");
  assert.equal(memberMenu.length, 1);
  assert.match(memberMenu[0], /Добро пожаловать.*[\s\S]*Команды бота/);
  assert.equal(opened.mock.callCount(), 0);
  memberStatus = "left";
  assert.deepEqual(await run("/start"), ["sendRichMessage"]);
  assert.equal(opened.mock.callCount(), 1);
  await deliverClubniPaymentWelcome(payment, payment.clubId, { repository, sendIntro: async () => {} });
  memberStatus = "member";
  assert.deepEqual(await run("/start clubni"), memberMenu);
  access = true;
  assert.deepEqual(await run("/start"), memberMenu);
  access = "error";
  for (memberStatus of ["member", "administrator", "creator", "restricted"]) {
    assert.deepEqual(await run("/start"), memberMenu);
  }
  assert.equal(opened.mock.callCount(), 1);
  memberStatus = "error";
  assert.match((await run("/start"))[0], /временно недоступен/);
  memberStatus = "left";
  access = false;
  assert.deepEqual(await run("/start"), ["check", "sendRichMessage"]);
  assert.match((await run(start))[1], /нет действующей подписки/);
  access = true;
  assert.deepEqual(await run("/start"), ["check", CLUBNI_PAYMENT_WELCOME_TEXT]);
  assert.deepEqual(await run(start), ["check", "video"]);
  access = false;
  assert.deepEqual(await run("/start clubni"), ["check", "sendRichMessage"]);
  assert.match((await run("Ответ"))[1], /нет действующей подписки/);
  assert.equal(await clubniOnboardingState(payment, repository), "video1");
  access = true;
  assert.deepEqual(await run("Ответ"), ["check", "video"]);
  access = false;
  assert.match((await run(next))[1], /нет действующей подписки/);
  assert.equal(await clubniOnboardingState(payment, repository), "video2");
  access = "error";
  assert.match((await run("/start"))[1], /Не удалось проверить/);
  assert.match((await run(next))[1], /Не удалось проверить/);
  access = true;
  assert.deepEqual(await run(next), ["check", "unban", "invite", "post"]);
  repository.events.splice(repository.events.findIndex((e) => e.eventType === "clubni_onboarding_final"), 1);
  access = false;
  assert.deepEqual(await run("/start"), ["check", "sendRichMessage"]);
  access = true;
  assert.deepEqual(await run("/start"), ["check", "post"]);
  assert.deepEqual(await run("/start"), ["check", invite]);
  memberStatus = "member";
  assert.deepEqual(await run("/start"), memberMenu);
  user.joinedAt = new Date();
  memberStatus = "left";
  assert.deepEqual(await run("/start"), ["check", "unban", "invite", invite]);
  assert.deepEqual(await run("join", payment.telegramUserId + 1), ["decline"]);
  access = false;
  assert.deepEqual(await run("join"), ["check", "decline"]);
  access = "invalid";
  assert.deepEqual(await run("join"), ["check"]);
  access = true;
  assert.deepEqual(await run("join"), ["check", "approve", "revoke"]);
  access = false;
  t.mock.timers.setTime(CLUB_SALES_CLOSES_AT.getTime() + 1);
  assert.match((await run("/start"))[1], /Сейчас вход закрыт/);
  memberStatus = "member";
  assert.deepEqual(await run("/start"), memberMenu);
});
