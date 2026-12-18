import { test } from "node:test";
import assert from "node:assert/strict";
import { decideFollowup, escalationLevel, draftFollowupV2, sandboxUpiLink, quietHold, MAX_FOLLOWUPS, draftFollowup } from "../src/followup.mjs";

const IST = "Asia/Kolkata";
const at = (iso) => new Date(iso);

test("escalation: 0 friendly, 1 firm, 2 and 3 final", () => {
  assert.equal(escalationLevel(0), "friendly");
  assert.equal(escalationLevel(1), "firm");
  assert.equal(escalationLevel(2), "final");
  assert.equal(escalationLevel(MAX_FOLLOWUPS), "final");
  assert.throws(() => escalationLevel(-1), /whole number/);
  assert.throws(() => escalationLevel(1.5), /whole number/);
});

test("MAX_FOLLOWUPS cap still 3 and blocks a fourth follow-up", () => {
  assert.equal(MAX_FOLLOWUPS, 3);
  const d = decideFollowup({ promise: { status: "confirmed", promisedBy: "2026-12-01", followups: 3, orderId: "o" }, order: { status: "unpaid" }, preferences: [], today: "2026-12-20" });
  assert.equal(d.send, false);
  assert.match(d.reason, /limit/);
});

test("partial promises count as open for follow-up", () => {
  const base = { promise: { status: "partial", promisedBy: "2026-12-01", followups: 0, orderId: "o" }, order: { status: "unpaid" }, preferences: [], today: "2026-12-20" };
  assert.equal(decideFollowup(base).send, true);
});

test("kept promises are still not followed up", () => {
  const d = decideFollowup({ promise: { status: "kept", promisedBy: "2026-12-01", followups: 0 }, order: { status: "unpaid" }, preferences: [], today: "2026-12-20" });
  assert.equal(d.send, false);
  assert.match(d.reason, /kept/);
});

test("draft USD 60 renders $60 with order id and original due date", () => {
  const text = draftFollowupV2({ promise: { amountUsd: 60, orderId: "ord-901", promisedBy: "2026-12-15" }, customer: { name: "Dana Lee" }, order: { id: "ord-901" }, shop: { currency: "USD" }, level: "friendly", lang: "en" });
  assert.match(text, /\$60/);
  assert.match(text, /ord-901/);
  assert.match(text, /2026-12-15/);
  assert.match(text, /^Hi Dana,/);
});

test("draft INR amount has no thousands separator", () => {
  const text = draftFollowupV2({ promise: { amountUsd: 1200, orderId: "ord-1", promisedBy: "2026-12-15" }, customer: { name: "Amit" }, shop: { currency: "INR" }, level: "firm", lang: "en" });
  assert.match(text, /₹1200/);
  assert.doesNotMatch(text, /1,200/);
});

test("each tone differs and final says the owner will contact directly", () => {
  const args = { promise: { amountUsd: 500, orderId: "ord-2", promisedBy: "2026-12-15" }, customer: { name: "Rahul" }, shop: { currency: "INR" }, lang: "en" };
  const f = draftFollowupV2({ ...args, level: "friendly" });
  const r = draftFollowupV2({ ...args, level: "firm" });
  const fin = draftFollowupV2({ ...args, level: "final" });
  assert.notEqual(f, r);
  assert.notEqual(r, fin);
  assert.match(r, /overdue/);
  assert.match(r, /date/);
  assert.match(fin, /last reminder/);
  assert.match(fin, /owner will contact you directly/);
});

test("hi drafts are Hinglish with aap/kripya and keep amount and order", () => {
  for (const level of ["friendly", "firm", "final"]) {
    const t = draftFollowupV2({ promise: { amountUsd: 300, orderId: "ord-f25", promisedBy: "2026-12-15" }, customer: { name: "Rahul Sharma" }, shop: { currency: "INR" }, level, lang: "hi" });
    assert.match(t, /aap|kripya/i, level);
    assert.match(t, /₹300/, level);
    assert.match(t, /ord-f25/, level);
    assert.match(t, /2026-12-15/, level);
  }
});

test("hi defaults from customer.lang when lang not passed", () => {
  const t = draftFollowupV2({ promise: { amountUsd: 10, orderId: "o", promisedBy: "2026-12-15" }, customer: { name: "A", lang: "hi" }, shop: { currency: "USD" }, level: "friendly" });
  assert.match(t, /Namaste/);
});

test("upiLink adds a labelled sandbox line on its own line", () => {
  const link = sandboxUpiLink({ shop: { currency: "INR" }, orderId: "ord-f21", amountMinor: 50000 });
  const t = draftFollowupV2({ promise: { amountUsd: 500, orderId: "ord-f21", promisedBy: "2026-12-15" }, customer: { name: "Amit" }, shop: { currency: "INR" }, level: "friendly", lang: "en", upiLink: link });
  const lines = t.split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[1], `[SANDBOX payment link, not real] ${link}`);
});

test("no upiLink means no payment line", () => {
  const t = draftFollowupV2({ promise: { amountUsd: 5, orderId: "o", promisedBy: "2026-12-15" }, customer: { name: "A" }, shop: { currency: "USD" }, level: "friendly", lang: "en" });
  assert.doesNotMatch(t, /SANDBOX/);
  assert.equal(t.includes("\n"), false);
});

test("draft rejects bad input clearly", () => {
  const ok = { promise: { amountUsd: 5, orderId: "o", promisedBy: "2026-12-15" }, customer: { name: "A" }, shop: { currency: "USD" }, level: "friendly", lang: "en" };
  assert.throws(() => draftFollowupV2({ ...ok, promise: null }), /promise is required/);
  assert.throws(() => draftFollowupV2({ ...ok, lang: "fr" }), /unsupported lang/);
  assert.throws(() => draftFollowupV2({ ...ok, level: "angry" }), /unknown level/);
});

test("draftFollowup (v1) is unchanged", () => {
  const t = draftFollowup({ promise: { amountUsd: 60, orderId: "ord-901", promisedBy: "2026-12-15" }, customer: { name: "Dana Lee" } });
  assert.match(t, /\$60/);
  assert.match(t, /ord-901/);
});

test("sandboxUpiLink has the documented shape", () => {
  assert.equal(sandboxUpiLink({ shop: { currency: "INR" }, orderId: "ord-f21", amountMinor: 50000 }), "upi://pay?pa=sandbox.shoppilot@invalid&am=500&cu=INR&tn=ord-f21");
  assert.equal(sandboxUpiLink({ shop: { currency: "USD" }, orderId: "o1", amountMinor: 1050 }), "upi://pay?pa=sandbox.shoppilot@invalid&am=10.5&cu=USD&tn=o1");
});

test("sandboxUpiLink rejects non-positive or fractional minor units", () => {
  assert.throws(() => sandboxUpiLink({ shop: {}, orderId: "o", amountMinor: 0 }), /positive whole number/);
  assert.throws(() => sandboxUpiLink({ shop: {}, orderId: "o", amountMinor: 10.5 }), /positive whole number/);
  assert.throws(() => sandboxUpiLink({ shop: {}, orderId: "", amountMinor: 100 }), /orderId/);
});

test("quiet hours in IST: 20:59 not held, 21:00 held", () => {
  assert.deepEqual(quietHold(at("2026-12-20T15:29:00Z"), IST), { hold: false, releaseAt: null }); // 20:59
  const h = quietHold(at("2026-12-20T15:30:00Z"), IST); // 21:00
  assert.equal(h.hold, true);
  assert.equal(h.releaseAt.toISOString(), "2026-12-21T03:30:00.000Z");
});

test("quiet hours in IST: 08:59 held until today 09:00, 09:00 not held", () => {
  const early = quietHold(at("2026-12-20T03:29:00Z"), IST); // 08:59
  assert.equal(early.hold, true);
  assert.equal(early.releaseAt.toISOString(), "2026-12-20T03:30:00.000Z");
  assert.deepEqual(quietHold(at("2026-12-20T03:30:00Z"), IST), { hold: false, releaseAt: null }); // 09:00
});

test("quiet hours: midday and 23:30 and 00:30 edges", () => {
  assert.equal(quietHold(at("2026-12-20T06:30:00Z"), IST).hold, false); // 12:00
  const late = quietHold(at("2026-12-20T18:00:00Z"), IST); // 23:30 IST
  assert.equal(late.hold, true);
  assert.equal(late.releaseAt.toISOString(), "2026-12-21T03:30:00.000Z");
  const after = quietHold(at("2026-12-20T19:00:00Z"), IST); // 00:30 IST on Dec 21
  assert.equal(after.hold, true);
  assert.equal(after.releaseAt.toISOString(), "2026-12-21T03:30:00.000Z");
});

test("quiet hours roll over the month end and year end", () => {
  // 31 Dec 2026 22:00 IST -> release 1 Jan 2027 09:00 IST
  const ny = quietHold(at("2026-12-31T16:30:00Z"), IST);
  assert.equal(ny.hold, true);
  assert.equal(ny.releaseAt.toISOString(), "2027-01-01T03:30:00.000Z");
  // 1 Jan 2027 05:00 IST -> release same day 09:00 IST
  const early = quietHold(at("2027-01-01T23:30:00Z"), IST); // 2027-01-02 05:00 IST
  assert.equal(early.releaseAt.toISOString(), "2027-01-02T03:30:00.000Z");
  // 30 Nov at 22:00 IST -> 1 Dec 09:00 IST
  const nov = quietHold(at("2026-11-30T16:30:00Z"), IST);
  assert.equal(nov.releaseAt.toISOString(), "2026-12-01T03:30:00.000Z");
});

test("quiet hours use shop timezone, not UTC", () => {
  // 16:30Z is 22:00 in Kolkata (held), but 16:30 wall-clock in UTC (not held)
  assert.equal(quietHold(at("2026-12-20T16:30:00Z"), IST).hold, true);
  assert.equal(quietHold(at("2026-12-20T16:30:00Z"), "UTC").hold, false);
});

test("quietHold custom window is honoured", () => {
  const r = quietHold(at("2026-12-20T06:30:00Z"), IST, { start: 12, end: 14 }); // 12:00 IST
  assert.equal(r.hold, true);
  assert.equal(r.releaseAt.toISOString(), "2026-12-20T08:30:00.000Z");
});
