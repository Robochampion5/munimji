import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBriefing } from "../src/briefing.mjs";

const shop = { id: "shop-1", currency: "INR", timezone: "Asia/Kolkata", ownerLang: "hinglish" };
const customers = [
  { id: "cust-101", name: "Rahul Sharma" },
  { id: "cust-102", name: "Sunita Devi" },
  { id: "cust-103", name: "Amit Gupta" },
];
// now = 2026-12-18 11:30 IST, so "today" is 2026-12-18
const now = new Date("2026-12-18T06:00:00Z");
const promise = (over) => ({ id: "p", customerId: "cust-101", orderId: "ord-x", amountUsd: 100, status: "confirmed", promisedBy: "2026-12-20", ...over });
const orders = (ids) => ids.map((id) => ({ id, status: "unpaid" }));
const build = (over = {}) => buildBriefing({ shop, customers, orders: [], promises: [], payments: [], pendingApprovals: 0, now, lang: "en", ...over });

test("buckets: due today, overdue, expected this week", () => {
  const ps = [
    promise({ id: "a", orderId: "ord-a", amountUsd: 300, promisedBy: "2026-12-18" }),
    promise({ id: "b", orderId: "ord-b", amountUsd: 450, customerId: "cust-103", promisedBy: "2026-12-15" }),
    promise({ id: "c", orderId: "ord-c", amountUsd: 700, customerId: "cust-102", promisedBy: "2026-12-24" }),
  ];
  const r = build({ promises: ps, orders: orders(["ord-a", "ord-b", "ord-c"]) });
  assert.deepEqual(r.dueToday.map((i) => i.orderId), ["ord-a"]);
  assert.deepEqual(r.overdue.map((i) => i.orderId), ["ord-b"]);
  assert.equal(r.expectedWeekMinor, 30000 + 70000);
  assert.match(r.text, /Due today: 1 \(total ₹300\)/);
  assert.match(r.text, /Overdue: 1 \(total ₹450\)/);
  assert.match(r.text, /Expected this week: ₹1000/);
});

test("item shape and names", () => {
  const r = build({ promises: [promise({ id: "p9", orderId: "ord-9", amountUsd: 42, promisedBy: "2026-12-18" })] });
  assert.deepEqual(r.dueToday[0], { promiseId: "p9", customerId: "cust-101", name: "Rahul Sharma", orderId: "ord-9", amountMinor: 4200, promisedBy: "2026-12-18" });
  assert.match(r.text, /Rahul Sharma, ord-9, ₹42/);
});

test("week window: today+6 included, today+7 excluded", () => {
  const ps = [
    promise({ id: "in", orderId: "o1", amountUsd: 10, promisedBy: "2026-12-24" }),
    promise({ id: "out", orderId: "o2", amountUsd: 999, promisedBy: "2026-12-25" }),
  ];
  const r = build({ promises: ps, orders: orders(["o1", "o2"]) });
  assert.equal(r.expectedWeekMinor, 1000);
});

test("month rollover: week spans 28 Dec to 3 Jan", () => {
  const late = new Date("2026-12-28T06:00:00Z"); // 28 Dec IST
  const ps = [
    promise({ id: "x", orderId: "o1", amountUsd: 5, promisedBy: "2027-01-03" }),
    promise({ id: "y", orderId: "o2", amountUsd: 7, promisedBy: "2027-01-04" }),
  ];
  const r = build({ promises: ps, orders: orders(["o1", "o2"]), now: late });
  assert.equal(r.expectedWeekMinor, 500);
  assert.equal(r.dueToday.length, 0);
});

test("IST date: 00:30 IST on 19 Dec is still 18 Dec in UTC, so the due-today uses shop date", () => {
  const justAfterMidnight = new Date("2026-12-18T19:00:00Z"); // 00:30 IST 19 Dec
  const r = build({ promises: [promise({ id: "z", orderId: "o1", amountUsd: 1, promisedBy: "2026-12-19" })], orders: orders(["o1"]), now: justAfterMidnight });
  assert.equal(r.dueToday.length, 1);
});

test("paid orders and kept promises are excluded", () => {
  const ps = [
    promise({ id: "paid", orderId: "op", amountUsd: 80, promisedBy: "2026-12-18" }),
    promise({ id: "kept", orderId: "ok", amountUsd: 90, promisedBy: "2026-12-18", status: "kept" }),
  ];
  const r = build({ promises: ps, orders: [{ id: "op", status: "paid" }, { id: "ok", status: "unpaid" }] });
  assert.equal(r.dueToday.length, 0);
  assert.equal(r.expectedWeekMinor, 0);
});

test("partial promises count", () => {
  const r = build({ promises: [promise({ id: "pp", orderId: "o1", amountUsd: 25, status: "partial", promisedBy: "2026-12-18" })], orders: orders(["o1"]) });
  assert.equal(r.dueToday.length, 1);
});

test("nothing due: text says nothing and shows no far-future amount", () => {
  const r = build({ promises: [promise({ id: "far", orderId: "o1", amountUsd: 900, promisedBy: "2027-01-10" })], orders: orders(["o1"]) });
  assert.match(r.text, /Due today: 0 \(total ₹0\) - nothing/);
  assert.match(r.text, /Overdue: 0 \(total ₹0\) - nothing/);
  assert.match(r.text, /Approvals pending: 0 - nothing pending/);
  assert.doesNotMatch(r.text, /900/);
  assert.equal(r.expectedWeekMinor, 0);
});

test("pending approvals: number or array both count", () => {
  assert.equal(build({ pendingApprovals: 2 }).pendingApprovals, 2);
  const r = build({ pendingApprovals: [{ kind: "refund" }] });
  assert.equal(r.pendingApprovals, 1);
  assert.match(r.text, /Approvals pending: 1/);
});

test("hi text uses hi labels and the hi empty-pending phrase", () => {
  const r = build({ lang: "hi" });
  assert.match(r.text, /Aaj due: 0/);
  assert.match(r.text, /Is hafte expected: ₹0/);
  assert.match(r.text, /nothing pending, sab theek hai/);
});

test("hi text lists items in the same shape", () => {
  const r = build({ lang: "hi", promises: [promise({ id: "h", orderId: "ord-h", amountUsd: 200, promisedBy: "2026-12-18" })], orders: orders(["ord-h"]) });
  assert.match(r.text, /Aaj due: 1 \(total ₹200\)/);
  assert.match(r.text, /Rahul Sharma, ord-h, ₹200/);
});

test("amounts use plain digits (no thousands separator)", () => {
  const r = build({ promises: [promise({ id: "big", orderId: "o1", amountUsd: 1234, promisedBy: "2026-12-18" })], orders: orders(["o1"]) });
  assert.match(r.text, /₹1234/);
  assert.doesNotMatch(r.text, /1,234/);
});

test("unknown customer falls back to the customer id", () => {
  const r = build({ promises: [promise({ id: "u", customerId: "cust-999", orderId: "o1", amountUsd: 3, promisedBy: "2026-12-18" })], orders: orders(["o1"]) });
  assert.equal(r.dueToday[0].name, "cust-999");
});

test("bad arguments throw clear errors", () => {
  assert.throws(() => build({ now: "2026-12-18" }), /valid Date/);
  assert.throws(() => build({ lang: "fr" }), /unsupported lang/);
  assert.throws(() => buildBriefing({ customers, orders: [], promises: [], now }), /shop is required/);
});

test("briefing is read-only and deterministic", () => {
  const ps = [promise({ id: "d", orderId: "o1", amountUsd: 15, promisedBy: "2026-12-18" })];
  const snapshot = JSON.stringify(ps);
  const a = build({ promises: ps, orders: orders(["o1"]) });
  const b = build({ promises: ps, orders: orders(["o1"]) });
  assert.equal(JSON.stringify(ps), snapshot);
  assert.deepEqual(a, b);
});
