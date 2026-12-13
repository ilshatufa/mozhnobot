import assert from "node:assert/strict";
import test from "node:test";
import {
  CLUB_SALES_CLOSES_AT,
  CLUB_SALES_OPENS_AT,
  CLUB_SALES_START_MARKDOWN,
  CLUB_SALES_WAITLIST_MARKDOWN,
  isClubSalesOpen,
} from "./club-sales.js";

test("sales open only within the December window through the last Moscow millisecond", () => {
  assert.equal(isClubSalesOpen(new Date("2026-10-18T20:59:59.000Z")), false);
  assert.equal(isClubSalesOpen(new Date("2026-12-13T12:52:23.999Z")), false);
  assert.equal(isClubSalesOpen(CLUB_SALES_OPENS_AT), true);
  assert.equal(isClubSalesOpen(new Date("2026-12-13T12:52:24Z")), true);
  assert.equal(isClubSalesOpen(new Date("2026-12-14T20:59:59.999Z")), true);
  assert.equal(isClubSalesOpen(CLUB_SALES_CLOSES_AT), true);
  assert.equal(isClubSalesOpen(new Date("2026-12-14T21:00:00.000Z")), false);
});

test("sales messages contain the deadline and all entry options", () => {
  for (const message of [CLUB_SALES_START_MARKDOWN, CLUB_SALES_WAITLIST_MARKDOWN]) {
    assert.match(message, /14 декабря включительно, до 23:59:59 МСК/);
    assert.doesNotMatch(message, /октября/);
    assert.match(message, /we_clubni_bot/);
    assert.match(message, /your_clubni_bot/);
    assert.match(message, /mozhno_vpn_bot/);
  }
});
