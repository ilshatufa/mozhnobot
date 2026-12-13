import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../database.js";
import { logger } from "../logger.js";
import {
  CLUB_SALES_CLOSES_AT,
  CLUB_SALES_OFFER_EVENT,
  CLUB_SALES_OPENS_AT,
} from "../messages/club-sales.js";
import { type AuthContext } from "../middlewares/auth.js";

const EXCLUDED_SALES_USER_IDS = new Set([
  "385886382", // aisylu_psy
  "6058947423", // timur_tets
  "5842794618", // developer135
]);
const PAYMENT_EVENT = "clubni_payment_succeeded";
const ONBOARDING_EVENTS = [
  "clubni_onboarding_intro",
  "clubni_onboarding_answer",
  "clubni_onboarding_access",
  "clubni_onboarding_final",
] as const;

const reportDateFormatter = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const percentageFormatter = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 1,
});

type PaymentWithoutMembership = {
  telegramId: bigint;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  paidAt: Date;
};

export type SalesReport = {
  cohort: number;
  notAuthorized: number;
  authorizedNotStarted: number;
  pending: number;
  closedUnpaid: number;
  paid: number;
  paidAndJoined: number;
  paidWithoutMembership: PaymentWithoutMembership[];
  onboardingStarted: number;
  onboardingAnswered: number;
  onboardingAccessGranted: number;
  onboardingCompleted: number;
};

type SalesCohortEntry = {
  telegramId: bigint;
  enteredAt: Date;
};

const clubniFunnelSchema = z.object({
  cohort: z.number().int().nonnegative(),
  notAuthorized: z.number().int().nonnegative(),
  authorizedNotStarted: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  closedUnpaid: z.number().int().nonnegative(),
});

function escapeRichMarkdown(value: string): string {
  return value.replace(/([\\`*_{}\[\]()<>#+.!|~-])/g, "\\$1");
}

function personLink(person: PaymentWithoutMembership): string {
  const name = [person.firstName, person.lastName].filter(Boolean).join(" ");
  if (person.username) {
    const label = name ? `@${person.username} · ${name}` : `@${person.username}`;
    return `[${escapeRichMarkdown(label)}](https://t.me/${person.username})`;
  }

  const label = name || `Telegram ID ${person.telegramId}`;
  return `[${escapeRichMarkdown(label)}](tg://user?id=${person.telegramId})`;
}

function countUsersByEvent(
  events: Array<{ eventType: string; targetUserTelegramId: bigint | null }>,
  eventType: string,
): number {
  return new Set(
    events
      .filter((event) => event.eventType === eventType && event.targetUserTelegramId !== null)
      .map((event) => String(event.targetUserTelegramId)),
  ).size;
}

export function buildSalesReportMarkdown(report: SalesReport): string {
  const paidFromCohortPercent = percentageFormatter.format(
    report.cohort === 0 ? 0 : (report.paid / report.cohort) * 100,
  );
  const salesTable = [
    "| Воронка | Людей |",
    "| :--- | ---: |",
    `| Получили ссылку в боте | **${report.cohort}** |`,
    `| Не авторизовались | **${report.notAuthorized}** |`,
    `| Авторизовались, но не начали оформление | **${report.authorizedNotStarted}** |`,
    `| Ожидают оплаты | **${report.pending}** |`,
    `| Закрыли без оплаты | **${report.closedUnpaid}** |`,
    `| Оплатили | **${report.paid}** |`,
    `| Оплатили и вступили | **${report.paidAndJoined}** |`,
    `| Оплатили, но не вступили | **${report.paidWithoutMembership.length}** |`,
    `| Конверсия в оплату | **${paidFromCohortPercent}%** |`,
  ].join("\n");

  const onboardingTable = [
    "| Этап | Людей |",
    "| :--- | ---: |",
    `| Начали | **${report.onboardingStarted}** |`,
    `| Ответили на вопрос | **${report.onboardingAnswered}** |`,
    `| Получили доступ | **${report.onboardingAccessGranted}** |`,
    `| Завершили | **${report.onboardingCompleted}** |`,
  ].join("\n");

  const paidWithoutMembershipBlock = report.paidWithoutMembership.length
    ? [
        `**Оплатили, но не вступили · ${report.paidWithoutMembership.length}**`,
        "",
        "| Пользователь | Дата оплаты |",
        "| :--- | ---: |",
        ...report.paidWithoutMembership.map((person) =>
          `| ${personLink(person)} | ${escapeRichMarkdown(reportDateFormatter.format(person.paidAt))} |`,
        ),
      ].join("\n")
    : [
        "**Оплатили, но не вступили · 0**",
        "",
        report.paid ? "Все оплатившие вступили в клуб ✅" : "Оплат пока нет",
      ].join("\n");

  return [
    [
      "**Продажи клуба «МОЖНО»**",
      "",
      `${escapeRichMarkdown(reportDateFormatter.format(CLUB_SALES_OPENS_AT))} — ${escapeRichMarkdown(reportDateFormatter.format(CLUB_SALES_CLOSES_AT))} МСК`,
    ].join("\n"),
    salesTable,
    ["**Онбординг после оплаты**", "", onboardingTable].join("\n"),
    paidWithoutMembershipBlock,
  ].join("\n\n\u2800\n\n");
}

async function loadSalesReport(): Promise<SalesReport> {
  const before = new Date(CLUB_SALES_CLOSES_AT.getTime() + 1);
  const window = { gte: CLUB_SALES_OPENS_AT, lt: before };
  const offers = await prisma.clubEvent.findMany({
    where: {
      occurredAt: window,
      OR: [
        { eventType: CLUB_SALES_OFFER_EVENT },
        { eventType: "sales_broadcast_sent" },
        { eventType: "sales_reminder_sent" },
        {
          eventType: "waitlist_broadcast_sent",
          payload: { path: ["campaign"], string_starts_with: "waitlist-club-launch-" },
        },
      ],
    },
    select: { targetUserTelegramId: true, occurredAt: true },
    orderBy: { occurredAt: "asc" },
  });
  const cohortByTelegramId = new Map<string, SalesCohortEntry>();
  for (const offer of offers) {
    const telegramId = offer.targetUserTelegramId;
    if (telegramId === null) continue;
    const key = String(telegramId);
    if (EXCLUDED_SALES_USER_IDS.has(key) || cohortByTelegramId.has(key)) continue;
    cohortByTelegramId.set(key, { telegramId, enteredAt: offer.occurredAt });
  }

  const cohortEntries = [...cohortByTelegramId.values()];
  const cohortTelegramIds = cohortEntries.map((entry) => entry.telegramId);

  const funnel = await loadClubniFunnel(cohortEntries, before);

  const paymentEvents = await prisma.clubEvent.findMany({
    where: {
      eventType: PAYMENT_EVENT,
      occurredAt: window,
      targetUserTelegramId: { in: cohortTelegramIds },
      payload: { path: ["clubId"], equals: config.clubniPayment.clubId },
    },
    select: {
      targetUserTelegramId: true,
      occurredAt: true,
    },
    orderBy: { occurredAt: "asc" },
  });
  const firstPaymentByUser = new Map<string, { telegramId: bigint; paidAt: Date }>();
  for (const payment of paymentEvents) {
    if (payment.targetUserTelegramId === null) continue;
    const key = String(payment.targetUserTelegramId);
    const cohortEntry = cohortByTelegramId.get(key);
    if (!cohortEntry || payment.occurredAt < cohortEntry.enteredAt) continue;
    if (!firstPaymentByUser.has(key)) {
      firstPaymentByUser.set(key, {
        telegramId: payment.targetUserTelegramId,
        paidAt: payment.occurredAt,
      });
    }
  }

  const paymentUserIds = [...firstPaymentByUser.values()].map((payment) => payment.telegramId);
  const [users, onboardingEvents] = await Promise.all([
    paymentUserIds.length
      ? prisma.user.findMany({
          where: { telegramId: { in: paymentUserIds } },
          select: {
            telegramId: true,
            username: true,
            firstName: true,
            lastName: true,
            joinedAt: true,
          },
        })
      : [],
    paymentUserIds.length
      ? prisma.clubEvent.findMany({
          where: {
            eventType: { in: [...ONBOARDING_EVENTS] },
            targetUserTelegramId: { in: paymentUserIds },
            occurredAt: window,
            payload: { path: ["clubId"], equals: config.clubniPayment.clubId },
          },
          select: { eventType: true, targetUserTelegramId: true },
        })
      : [],
  ]);
  const usersByTelegramId = new Map(users.map((user) => [String(user.telegramId), user]));

  const paidWithoutMembership = [...firstPaymentByUser.values()]
    .filter((payment) => {
      const joinedAt = usersByTelegramId.get(String(payment.telegramId))?.joinedAt;
      return !joinedAt || joinedAt < payment.paidAt || joinedAt >= before;
    })
    .map((payment) => {
      const user = usersByTelegramId.get(String(payment.telegramId));
      return {
        telegramId: payment.telegramId,
        username: user?.username ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        paidAt: payment.paidAt,
      };
    });

  return {
    cohort: cohortEntries.length,
    notAuthorized: funnel.notAuthorized,
    authorizedNotStarted: funnel.authorizedNotStarted,
    pending: funnel.pending,
    closedUnpaid: funnel.closedUnpaid,
    paid: firstPaymentByUser.size,
    paidAndJoined: firstPaymentByUser.size - paidWithoutMembership.length,
    paidWithoutMembership,
    onboardingStarted: countUsersByEvent(onboardingEvents, "clubni_onboarding_intro"),
    onboardingAnswered: countUsersByEvent(onboardingEvents, "clubni_onboarding_answer"),
    onboardingAccessGranted: countUsersByEvent(onboardingEvents, "clubni_onboarding_access"),
    onboardingCompleted: countUsersByEvent(onboardingEvents, "clubni_onboarding_final"),
  };
}

async function loadClubniFunnel(entries: SalesCohortEntry[], before: Date) {
  if (!config.clubniSalesReport.enabled || !config.clubniPayment.clubId) {
    throw new Error("Clubni sales report integration is not configured");
  }
  const response = await fetch(config.clubniSalesReport.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.clubniSalesReport.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      clubId: config.clubniPayment.clubId,
      before: before.toISOString(),
      cohort: entries.map((entry) => ({
        telegramUserId: String(entry.telegramId),
        enteredAt: entry.enteredAt.toISOString(),
      })),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Clubni sales report returned ${response.status}`);
  }
  const funnel = clubniFunnelSchema.parse(await response.json());
  if (funnel.cohort !== entries.length) {
    throw new Error("Clubni sales report cohort does not match MozhnoBot cohort");
  }
  return funnel;
}

async function sendRichReport(ctx: AuthContext, markdown: string): Promise<void> {
  await ctx.telegram.callApi("sendRichMessage" as never, {
    chat_id: ctx.chat!.id,
    rich_message: { markdown },
  } as never);
}

export async function salesReportHandler(ctx: AuthContext): Promise<void> {
  if (!config.botInboxGroupId || String(ctx.chat?.id) !== config.botInboxGroupId) {
    await ctx.reply("Команда /sales доступна в группе входящих сообщений МожноБота.");
    return;
  }

  let report: SalesReport;
  try {
    report = await loadSalesReport();
  } catch (error) {
    logger.error("Failed to build sales report", {
      error: error instanceof Error ? error.message : String(error),
    });
    await ctx.reply("Не удалось получить данные Clubni. Повторите команду позже.");
    return;
  }
  await sendRichReport(ctx, buildSalesReportMarkdown(report));
}
