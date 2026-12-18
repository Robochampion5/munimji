import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDate } from "../src/lang/index.mjs";

// 2026-12-20 is a Sunday. 12:00Z is 17:30 in Asia/Kolkata, still the 20th.
const now = new Date("2026-12-20T12:00:00Z");
const tz = "Asia/Kolkata";
const r = (w) => resolveDate(w, now, tz);

test("aaj, kal, parso and agle hafte", () => {
  assert.equal(r("aaj"), "2026-12-20");
  assert.equal(r("kal"), "2026-12-21");
  assert.equal(r("parso"), "2026-12-22");
  assert.equal(r("agle hafte"), "2026-12-27");
  assert.equal(r("Kal"), "2026-12-21");
});

test("shop timezone decides today, not UTC", () => {
  const lateUtc = new Date("2026-12-20T20:00:00Z"); // 01:30 on 21 Dec in Kolkata
  assert.equal(resolveDate("aaj", lateUtc, tz), "2026-12-21");
  assert.equal(resolveDate("aaj", lateUtc, "UTC"), "2026-12-20");
});

test("weekday names resolve to the next such day, never today", () => {
  assert.equal(r("somvar"), "2026-12-21");
  assert.equal(r("monday"), "2026-12-21");
  assert.equal(r("ravivar"), "2026-12-27"); // today is Sunday: next Sunday, not today
  assert.equal(r("sunday"), "2026-12-27");
  assert.equal(r("friday"), "2026-12-25");
  assert.equal(r("shukravar"), "2026-12-25");
  assert.equal(r("mangalvar"), "2026-12-22");
  assert.equal(r("budhvar"), "2026-12-23");
  assert.equal(r("guruvar"), "2026-12-24");
  assert.equal(r("shanivar"), "2026-12-26");
  assert.equal(r("agle somvar"), "2026-12-21");
  for (const w of ["sunday", "ravivar"]) assert.notEqual(r(w), "2026-12-20");
});

test("explicit dates and unknown words", () => {
  assert.equal(r("2026-12-30"), "2026-12-30");
  assert.equal(r("30/12/2026"), "2026-12-30");
  assert.equal(r("2026-02-30"), undefined);
  assert.equal(r("30/02/2026"), undefined);
  assert.equal(r("banana"), undefined);
  assert.equal(r(""), undefined);
  assert.equal(r(undefined), undefined);
  assert.throws(() => resolveDate("kal", "not a date", tz), /valid Date/);
});
