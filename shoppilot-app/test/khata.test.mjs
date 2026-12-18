import { test } from "node:test";
import assert from "node:assert/strict";
import { orderBalance, customerKhata, topDebtors, describeKhata, describeTopDebtors } from "../src/khata.mjs";

const NOW = new Date("2026-12-18T10:00:00Z"); // 15:30 on 18 Dec in Asia/Kolkata
const TZ = "Asia/Kolkata";
const ctx = (orders, payments = [], extra = {}) => ({ orders, payments, now: NOW, tz: TZ, ...extra });
const o = (id, customerId, createdAt, totalUsd = 1000) => ({ id, customerId, createdAt, totalUsd });

test("orderBalance: total minus received plus refund", () => {
  const order = o("A", "c1", "2026-12-17T09:00:00Z", 1000);
  const b = orderBalance(order, [{ orderId: "A", kind: "received", amountMinor: 30000 }]);
  assert.equal(b.totalMinor, 100000);
  assert.equal(b.paidMinor, 30000);
  assert.equal(b.openMinor, 70000);
});

test("orderBalance: charge counts as paid, other orders ignored", () => {
  const order = o("A", "c1", "2026-12-17T09:00:00Z", 1000);
  const b = orderBalance(order, [
    { orderId: "A", kind: "charge", amountMinor: 20000 },
    { orderId: "B", kind: "received", amountMinor: 99900 }
  ]);
  assert.equal(b.openMinor, 80000);
});

test("orderBalance: refund then re-open, open goes back up", () => {
  const order = { id: "C", customerId: "c1", totalMinor: 90000, createdAt: "2026-12-17T09:00:00Z" };
  const paid = [{ orderId: "C", kind: "received", amountMinor: 90000 }];
  assert.equal(orderBalance(order, paid).openMinor, 0);
  const refunded = [...paid, { orderId: "C", kind: "refund", amountMinor: 20000 }];
  assert.equal(orderBalance(order, refunded).openMinor, 20000);
  assert.equal(orderBalance(order, refunded).refundedMinor, 20000);
});

test("orderBalance: overpaid never goes below zero", () => {
  const order = { id: "D", customerId: "c1", totalMinor: 100000, createdAt: "2026-12-17T09:00:00Z" };
  const b = orderBalance(order, [{ orderId: "D", kind: "received", amountMinor: 120000 }]);
  assert.equal(b.openMinor, 0);
  assert.equal(b.paidMinor, 120000);
});

test("orderBalance: totalMinor wins over totalUsd, bad total throws", () => {
  const order = { id: "E", totalMinor: 5001, totalUsd: 1, createdAt: "2026-12-17T09:00:00Z" };
  assert.equal(orderBalance(order, []).totalMinor, 5001);
  assert.throws(() => orderBalance({ id: "F", totalMinor: 10.5, createdAt: "x" }, []), /whole, non-negative/);
  assert.throws(() => orderBalance({ id: "G", totalMinor: 100, createdAt: "x" }, [{ orderId: "G", kind: "received", amountMinor: 1.5 }]), /whole number/);
});

test("customerKhata: sums open orders and buckets by age in shop time", () => {
  const orders = [o("A", "c1", "2026-12-17T09:00:00Z", 1000), o("B", "c1", "2026-12-05T09:00:00Z", 500)];
  const payments = [{ orderId: "A", kind: "received", amountMinor: 30000 }];
  const k = customerKhata("c1", ctx(orders, payments));
  assert.equal(k.openMinor, 120000);
  assert.deepEqual(k.buckets, { "0-7": 70000, "8-30": 50000, "30+": 0 });
  assert.deepEqual(k.orders.map((x) => [x.orderId, x.ageDays, x.bucket]), [["A", 1, "0-7"], ["B", 13, "8-30"]]);
});

test("customerKhata: bucket boundaries 7, 8, 30, 31 days", () => {
  const orders = [
    o("d7", "c1", "2026-12-11T09:00:00Z", 1), // 7 days
    o("d8", "c1", "2026-12-10T09:00:00Z", 1), // 8 days
    o("d30", "c1", "2026-11-18T09:00:00Z", 1), // 30 days
    o("d31", "c1", "2026-11-17T09:00:00Z", 1) // 31 days
  ];
  const k = customerKhata("c1", ctx(orders));
  assert.deepEqual(k.orders.map((x) => x.bucket), ["0-7", "8-30", "8-30", "30+"]);
  assert.equal(k.buckets["30+"], 100);
});

test("customerKhata: age uses the shop date, not the UTC date", () => {
  // 20:00 UTC on 17 Dec is 01:30 on 18 Dec in Kolkata, so the order is 0 days old.
  const k = customerKhata("c1", ctx([o("A", "c1", "2026-12-17T20:00:00Z", 1)]));
  assert.equal(k.orders[0].ageDays, 0);
});

test("customerKhata: fully paid and other customers' orders are excluded", () => {
  const orders = [o("A", "c1", "2026-12-17T09:00:00Z", 1000), o("B", "c2", "2026-12-17T09:00:00Z", 700)];
  const payments = [{ orderId: "A", kind: "received", amountMinor: 100000 }];
  const k = customerKhata("c1", ctx(orders, payments));
  assert.equal(k.openMinor, 0);
  assert.deepEqual(k.orders, []);
  assert.deepEqual(k.buckets, { "0-7": 0, "8-30": 0, "30+": 0 });
});

test("customerKhata: refund re-opens the balance", () => {
  const orders = [o("A", "c1", "2026-12-17T09:00:00Z", 900)];
  const payments = [
    { orderId: "A", kind: "received", amountMinor: 90000 },
    { orderId: "A", kind: "refund", amountMinor: 20000 }
  ];
  assert.equal(customerKhata("c1", ctx(orders, payments)).openMinor, 20000);
});

const CUSTOMERS = [
  { id: "c1", name: "Amit" },
  { id: "c2", name: "Sunita" },
  { id: "c3", name: "Priya" },
  { id: "c4", name: "Anil" }
];
const DEBT_ORDERS = [
  o("o1", "c1", "2026-12-05T09:00:00Z", 1200),
  o("o2", "c2", "2026-12-17T09:00:00Z", 800),
  o("o3", "c3", "2026-12-05T09:00:00Z", 300),
  o("o4", "c4", "2026-12-05T09:00:00Z", 1200)
];
const DEBT_PAY = [{ orderId: "o3", kind: "received", amountMinor: 30000 }];

test("topDebtors: sorted by open desc, then name asc; paid customers excluded", () => {
  const list = topDebtors({ customers: CUSTOMERS, orders: DEBT_ORDERS, payments: DEBT_PAY, now: NOW, tz: TZ });
  assert.deepEqual(list.map((d) => d.name), ["Amit", "Anil", "Sunita"]);
  assert.deepEqual(list.map((d) => d.openMinor), [120000, 120000, 80000]);
  assert.equal(list[0].oldestAgeDays, 13);
  assert.equal(list[2].oldestAgeDays, 1);
});

test("topDebtors: default limit 5 and explicit limit", () => {
  const many = Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, name: `N${i}` }));
  const orders = many.map((c, i) => o(`ox${i}`, c.id, "2026-12-05T09:00:00Z", 100 + i));
  assert.equal(topDebtors({ customers: many, orders, payments: [], now: NOW, tz: TZ }).length, 5);
  assert.equal(topDebtors({ customers: many, orders, payments: [], now: NOW, tz: TZ, limit: 2 }).length, 2);
  assert.equal(topDebtors({ customers: many, orders, payments: [], now: NOW, tz: TZ, limit: 2 })[0].name, "N6");
});

test("describeKhata: Hinglish line in rupees with aging", () => {
  const orders = [o("A", "c1", "2026-12-17T09:00:00Z", 1200)];
  const khata = customerKhata("c1", ctx(orders));
  const text = describeKhata(khata, { customer: { name: "Amit" }, currency: "INR", lang: "hi" });
  assert.match(text, /^Amit ka baaki: ₹1200/);
  assert.match(text, /0-7 din ₹1200/);
});

test("describeKhata: English line and customer with nothing owed", () => {
  const khata = customerKhata("c1", ctx([o("A", "c1", "2026-12-17T09:00:00Z", 1200)]));
  assert.match(describeKhata(khata, { customer: { name: "Amit" }, currency: "INR", lang: "en" }), /^Amit owes ₹1200/);
  const none = customerKhata("c9", ctx([]));
  assert.equal(describeKhata(none, { customer: { name: "Rekha" }, currency: "INR", lang: "en" }), "Rekha owes nothing.");
  assert.equal(describeKhata(none, { customer: { name: "Rekha" }, currency: "INR", lang: "hi" }), "Rekha ka koi baaki nahi hai.");
});

test("describeTopDebtors: lists names and amounts in order, empty list handled", () => {
  const list = topDebtors({ customers: CUSTOMERS, orders: DEBT_ORDERS, payments: DEBT_PAY, now: NOW, tz: TZ });
  const text = describeTopDebtors(list, { currency: "INR", lang: "hi" });
  assert.ok(text.includes("1. Amit: ₹1200"));
  assert.ok(text.indexOf("Amit") < text.indexOf("Sunita"));
  assert.ok(!text.includes("Priya"));
  assert.equal(describeTopDebtors([], { currency: "INR", lang: "en" }), "No one owes anything right now.");
  assert.equal(describeTopDebtors([], { currency: "INR", lang: "hi" }), "Abhi kisi ka baaki nahi hai.");
});
