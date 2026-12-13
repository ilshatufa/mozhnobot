import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../config.js";
import { prisma } from "../database.js";
import { CLUB_SALES_OFFER_EVENT } from "../messages/club-sales.js";
import type { AuthContext } from "../middlewares/auth.js";
import { buildSalesReportMarkdown, salesReportHandler, type SalesReport } from "./sales-report.js";

test("formats sales totals and paid users without membership as rich markdown tables", () => {
  const report: SalesReport = {
    closedUnpaid: 1,
    cohort: 36,
    notAuthorized: 10,
    authorizedNotStarted: 14,
    pending: 7,
    paid: 4,
    paidAndJoined: 2,
    paidWithoutMembership: [
      {
        telegramId: 123n,
        username: "test_user",
        firstName: "Катя",
        lastName: "Тестова",
        paidAt: new Date("2026-12-14T05:22:08.000Z"),
      },
      {
        telegramId: 456n,
        username: null,
        firstName: "Анна",
        lastName: null,
        paidAt: new Date("2026-12-14T06:00:00.000Z"),
      },
    ],
    onboardingStarted: 4,
    onboardingAnswered: 3,
    onboardingAccessGranted: 2,
    onboardingCompleted: 2,
  };

  const markdown = buildSalesReportMarkdown(report);

  assert.match(markdown, /\| Получили ссылку в боте \| \*\*36\*\* \|/);
  assert.match(markdown, /\| Не авторизовались \| \*\*10\*\* \|/);
  assert.match(markdown, /\| Авторизовались, но не начали оформление \| \*\*14\*\* \|/);
  assert.match(markdown, /\| Ожидают оплаты \| \*\*7\*\* \|/);
  assert.match(markdown, /\| Закрыли без оплаты \| \*\*1\*\* \|/);
  assert.doesNotMatch(markdown, /октября|волна|B1–B6/);
  assert.match(markdown, /\| Оплатили, но не вступили \| \*\*2\*\* \|/);
  assert.match(markdown, /\| Конверсия в оплату \| \*\*11,1%\*\* \|/);
  assert.match(markdown, /\*\*Онбординг после оплаты\*\*/);
  assert.match(markdown, /\| Ответили на вопрос \| \*\*3\*\* \|/);
  assert.match(markdown, /\n\n⠀\n\n/);
  assert.match(markdown, /\[@test\\_user · Катя Тестова\]\(https:\/\/t\.me\/test_user\)/);
  assert.match(markdown, /\[Анна\]\(tg:\/\/user\?id=456\)/);
  assert.ok(markdown.includes(
    "| [@test\\_user · Катя Тестова](https://t.me/test_user) | 14 декабря 2026 г\\. в 08:22:08 |",
  ));
  assert.doesNotMatch(markdown, /^# /m);
});

test("shows a compact empty state when every paying user joined", () => {
  const report: SalesReport = {
    closedUnpaid: 0,
    cohort: 40,
    notAuthorized: 10,
    authorizedNotStarted: 14,
    pending: 8,
    paid: 8,
    paidAndJoined: 8,
    paidWithoutMembership: [],
    onboardingStarted: 8,
    onboardingAnswered: 8,
    onboardingAccessGranted: 8,
    onboardingCompleted: 8,
  };

  const markdown = buildSalesReportMarkdown(report);

  assert.match(markdown, /\*\*Оплатили, но не вступили · 0\*\*/);
  assert.match(markdown, /Все оплатившие вступили в клуб ✅/);
  assert.doesNotMatch(markdown, /\| Пользователь \| Дата оплаты \|/);
});

test("/sales uses only December deliveries, including returning visitors, once per person", async (t) => {
  const saved = { ...config };
  t.after(() => { Object.assign(config, saved); });
  const clubId = "11111111-1111-4111-8111-111111111111";
  Object.assign(config, {
    botInboxGroupId: "-100555",
    clubniPayment: { enabled: true, clubId },
    clubniSalesReport: { enabled: true, url: "https://clubni.test/internal/sales-funnel", token: "test" },
  });
  const start = new Date("2026-12-13T12:52:24Z");
  const before = new Date("2026-12-14T21:00:00Z");
  const target = (id: bigint, offset: number) => ({
    targetUserTelegramId: id, occurredAt: new Date(start.getTime() + offset),
  });
  let empty = true;
  type EventQuery = {
    where: {
      occurredAt: { gte: Date; lt: Date };
      OR?: { eventType: string }[];
      eventType?: string;
      payload: { equals: string };
      targetUserTelegramId: { in: bigint[] };
    };
  };
  const originalEvents = prisma.clubEvent.findMany;
  const originalUsers = prisma.user.findMany;
  t.after(() => {
    prisma.clubEvent.findMany = originalEvents;
    prisma.user.findMany = originalUsers;
  });
  Object.assign(prisma.clubEvent, { findMany: async ({ where }: EventQuery) => {
    assert.deepEqual(where.occurredAt, { gte: start, lt: before });
    if (where.OR) {
      assert.ok(where.OR.some((e: { eventType: string }) => e.eventType === CLUB_SALES_OFFER_EVENT));
      return empty ? [] : [target(1n, 0), target(1n, 1), target(2n, 2), target(3n, 3)];
    }
    assert.equal(where.payload.equals, clubId);
    if (where.eventType === "clubni_payment_succeeded") {
      assert.deepEqual(where.targetUserTelegramId.in, empty ? [] : [1n, 2n, 3n]);
      return empty ? [] : [target(3n, 0), target(2n, 4), target(2n, 5)];
    }
    assert.deepEqual(where.targetUserTelegramId.in, [2n]);
    return [{ eventType: "clubni_onboarding_intro", targetUserTelegramId: 2n }];
  } });
  Object.assign(prisma.user, { findMany: async () => [
    { telegramId: 2n, joinedAt: new Date("2026-10-12T12:00:00Z") },
  ] });
  let invalid = false;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const query = JSON.parse(String(options.body));
    assert.equal(query.clubId, clubId);
    assert.equal(query.before, before.toISOString());
    assert.deepEqual(query.cohort, empty ? [] : [target(1n, 0), target(2n, 2), target(3n, 3)].map(e => ({
      telegramUserId: String(e.targetUserTelegramId), enteredAt: e.occurredAt.toISOString(),
    })));
    return Response.json({
      cohort: query.cohort.length, notAuthorized: 0, authorizedNotStarted: 0,
      pending: empty ? 0 : 1, closedUnpaid: invalid ? undefined : empty ? 0 : 1,
    });
  });
  const sent: string[] = [];
  const replies: string[] = [];
  const ctx = {
    chat: { id: -100555 }, reply: async (s: string) => { replies.push(s); },
    telegram: { callApi: async (_method: string, data: { rich_message: { markdown: string } }) => {
      sent.push(data.rich_message.markdown);
    } },
  } as unknown as AuthContext;
  await salesReportHandler(ctx);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Оплат пока нет/);
  assert.doesNotMatch(sent[0], /Все оплатившие вступили|октября/);
  empty = false;
  await salesReportHandler(ctx);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /13 декабря.*15:52:24.*14 декабря.*23:59:59 МСК/);
  assert.match(sent[1], /Получили ссылку в боте \| \*\*3\*\*/);
  for (const label of ["Ожидают оплаты", "Закрыли без оплаты", "Оплатили", "Оплатили, но не вступили", "Начали"]) {
    assert.ok(sent[1].includes("| " + label + " | **1** |"), label);
  }
  invalid = true;
  await salesReportHandler(ctx);
  assert.equal(sent.length, 2);
  assert.match(replies[0], /Не удалось получить данные/);
});
