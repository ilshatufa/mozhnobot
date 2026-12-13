export const CLUB_SALES_OPENS_AT = new Date("2026-12-13T15:52:24+03:00");
export const CLUB_SALES_CLOSES_AT = new Date("2026-12-14T23:59:59.999+03:00");
export const CLUB_SALES_OFFER_EVENT = "club_sales_offer_sent";
const timeZone = "Europe/Moscow";
const lastDay = CLUB_SALES_CLOSES_AT.toLocaleDateString("ru-RU", { timeZone, day: "numeric", month: "long" });
const lastTime = CLUB_SALES_CLOSES_AT.toLocaleTimeString("ru-RU", { timeZone });
const deadline = `по ${lastDay} включительно, до ${lastTime} МСК`;

export const CLUB_SALES_START_MARKDOWN = `# Клуб «МОЖНО» открыт 🔥

Привет! Мы открыли ~~окно~~ форточку продаж в клуб «МОЖНО» — и будем очень рады видеть тебя внутри 💛

Это тёплое сообщество, где делятся опытом, помогают друг другу и вместе двигаются к своим целям.

<aside>Продажи открыты ${deadline}.</aside>

Выбирай подходящий тариф — и добро пожаловать!

## [🔥 Войти в клуб «МОЖНО»](https://t.me/we_clubni_bot?startapp=club_a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8)

---

## Не открылась страница выбора тарифа?

[Запасной вход](https://t.me/your_clubni_bot?startapp=club_a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8) — откроет ту же страницу через другой бот.

[МОЖНО VPN](https://t.me/mozhno_vpn_bot) — поможет, если обе ссылки не загружаются.

Нужна помощь со входом или оплатой? [Напиши Ирине](https://t.me/irina_ilina_kzn) — она поможет разобраться 🌿`;

export const CLUB_SALES_WAITLIST_MARKDOWN = `# Клуб «МОЖНО» открыт 🔥

Привет! У нас хорошие новости: **сейчас открыто окно продаж в клуб «МОЖНО»** 💛

⏳ Войти в клуб можно **${deadline}**.

Если хотелось присоединиться — выбирай подходящий тариф и заходи. Будем очень рады видеть тебя внутри!

[🔥 ВОЙТИ В КЛУБ «МОЖНО»](https://t.me/we_clubni_bot?startapp=club_a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8)

⠀

---

## Если страница не открылась

Не переживай — иногда Telegram капризничает. Попробуй запасной вход:

[🪞 ОТКРЫТЬ ЗАПАСНУЮ ССЫЛКУ](https://t.me/your_clubni_bot?startapp=club_a4bdeb8f-10b3-41a9-8d6a-cf145f5148d8)

⠀

---

## Если всё ещё не открывается

1. Запусти [🔐 МОЖНО VPN](https://t.me/mozhno_vpn_bot).
2. Подключись.
3. Снова нажми любую ссылку выше.

⠀

*Нужна помощь? Напиши Ирине [@irina_ilina_kzn](https://t.me/irina_ilina_kzn). Мы рядом и обязательно поможем 💛*`;

export function isClubSalesOpen(now: Date = new Date()): boolean {
  return now >= CLUB_SALES_OPENS_AT && now <= CLUB_SALES_CLOSES_AT;
}
