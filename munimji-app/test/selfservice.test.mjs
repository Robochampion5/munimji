// Unit tests for customer self-service (src/selfservice.mjs). Pure function: answers only from the asker's own records.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerSelf, NOT_ON_ACCOUNT } from "../src/selfservice.mjs";

const priya = { id: "cust-104", shopId: "shop-1", name: "Priya Iyer", phone: "919800000104" };
const amit = { id: "cust-103", shopId: "shop-1", name: "Amit Gupta", phone: "919800000103" };
const kumar = { id: "cust-200", shopId: "shop-1", name: "Kumar Nobody", phone: "919800000200" };

const orders = [
  { id: "ord-ss1", shopId: "shop-1", customerId: "cust-104", totalUsd: 1000, status: "unpaid", createdAt: "2026-12-05T09:00:00Z" },
  { id: "ord-ss2", shopId: "shop-1", customerId: "cust-104", totalMinor: 25050, status: "paid", createdAt: "2026-12-06T09:00:00Z" },
  { id: "ord-ss9", shopId: "shop-1", customerId: "cust-103", totalUsd: 1200, status: "unpaid", createdAt: "2026-12-05T09:00:00Z" },
];
// Payments view: received 300 on ord-ss1; Amit has 500 received on his own order.
const payments = [
  { orderId: "ord-ss1", kind: "received", amountMinor: 30000, key: "pay-ss1", at: "2026-12-10T10:00:00Z" },
  { orderId: "ord-ss2", kind: "received", amountMinor: 25050, key: "pay-ss2", at: "2026-12-07T10:00:00Z" },
  { orderId: "ord-ss9", kind: "received", amountMinor: 50000, key: "pay-ss9", at: "2026-12-11T10:00:00Z" },
];
const base = { customer: priya, orders, payments, promises: [], now: new Date("2026-12-18T00:00:00Z"), tz: "Asia/Kolkata", currency: "INR" };

test("order_status lists only the customer's own orders with paid and open amounts", () => {
  const out = answerSelf({ ...base, kind: "order_status", lang: "en" });
  assert.ok(out.includes("ord-ss1: unpaid, total ₹1000, paid ₹300, open ₹700"), out);
  assert.ok(out.includes("ord-ss2: paid, total ₹250.50, paid ₹250.50, open ₹0"), out);
  assert.ok(!out.includes("ord-ss9"));
  assert.ok(!out.includes("Amit"));
  assert.ok(!out.includes("1200"));
});

test("order_status with a valid own orderId shows just that order", () => {
  const out = answerSelf({ ...base, kind: "order_status", orderId: "ord-ss1" });
  assert.ok(out.includes("ord-ss1"));
  assert.ok(!out.includes("ord-ss2"));
});

test("a foreign orderId gets the exact refusal and no leak of the owner", () => {
  const out = answerSelf({ ...base, kind: "order_status", orderId: "ord-ss9" });
  assert.equal(out, NOT_ON_ACCOUNT);
  assert.equal(out, "I can't find that order on your account.");
  assert.ok(!out.includes("Amit"));
  assert.ok(!out.includes("1200"));
  assert.ok(!out.includes("ord-ss9"));
});

test("an unknown orderId gets the same refusal as a foreign one (no existence oracle)", () => {
  const unknown = answerSelf({ ...base, kind: "order_status", orderId: "ord-nope" });
  const foreign = answerSelf({ ...base, kind: "order_status", orderId: "ord-ss9" });
  assert.equal(unknown, foreign);
});

test("the Hinglish refusal keeps the English sentence", () => {
  const out = answerSelf({ ...base, kind: "order_status", orderId: "ord-ss9", lang: "hi" });
  assert.equal(out, "Yeh order aapke account par nahi mila (I can't find that order on your account).");
});

test("balance sums only the customer's own open amounts", () => {
  const out = answerSelf({ ...base, kind: "balance" });
  assert.equal(out, "Your balance is ₹700.");
  assert.ok(!out.includes("1200"));
});

test("balance with zero open says there is no balance due", () => {
  const onlyPaid = answerSelf({ ...base, kind: "balance", orderId: "ord-ss2" });
  assert.equal(onlyPaid, "You have no balance due.");
});

test("balance in Hinglish", () => {
  assert.equal(answerSelf({ ...base, kind: "balance", lang: "hi" }), "Aapka baaki ₹700 hai.");
  assert.equal(answerSelf({ ...base, kind: "balance", orderId: "ord-ss2", lang: "hi" }), "Aapka koi baaki nahi hai.");
});

test("balance restricted to a foreign orderId is refused", () => {
  assert.equal(answerSelf({ ...base, kind: "balance", orderId: "ord-ss9" }), NOT_ON_ACCOUNT);
});

test("a customer with no orders is told so, for both kinds", () => {
  const args = { ...base, customer: kumar };
  assert.equal(answerSelf({ ...args, kind: "order_status" }), "You have no orders on record.");
  assert.equal(answerSelf({ ...args, kind: "balance", lang: "hi" }), "Aapke account par koi order nahi hai.");
});

test("another customer's payments never change my balance (Amit's 500 received is not mine)", () => {
  // Amit: 1200 - 500 = 700. Priya: 1000 - 300 = 700. Same figure, so check Amit's own order is the only one listed.
  const out = answerSelf({ ...base, customer: amit, kind: "order_status" });
  assert.ok(out.includes("ord-ss9: unpaid, total ₹1200, paid ₹500, open ₹700"), out);
  assert.ok(!out.includes("ord-ss1"));
  const stranger = answerSelf({ ...base, customer: kumar, kind: "balance" });
  assert.equal(stranger, "You have no orders on record.");
});

test("a refund reduces paid and so raises the open amount", () => {
  const withRefund = [...payments, { orderId: "ord-ss1", kind: "refund", amountMinor: 10000, key: "ref-1", at: "2026-12-12T10:00:00Z" }];
  const out = answerSelf({ ...base, payments: withRefund, kind: "order_status", orderId: "ord-ss1" });
  assert.ok(out.includes("paid ₹200, open ₹800"), out);
});

test("a refund larger than the paid amount never drives open below zero", () => {
  const over = [...payments, { orderId: "ord-ss1", kind: "refund", amountMinor: 999999, key: "ref-2", at: "2026-12-12T10:00:00Z" }];
  const out = answerSelf({ ...base, payments: over, kind: "order_status", orderId: "ord-ss1" });
  assert.ok(out.includes("open ₹1000"), out);
  assert.ok(!out.includes("open -"));
});

test("charge payments count as paid", () => {
  const charged = [...payments, { orderId: "ord-ss1", kind: "charge", amountMinor: 70000, key: "chg-1", at: "2026-12-13T10:00:00Z" }];
  assert.equal(answerSelf({ ...base, payments: charged, kind: "balance" }), "You have no balance due.");
});

test("an unknown payment kind is a clear error", () => {
  const bad = [{ orderId: "ord-ss1", kind: "wire", amountMinor: 1, key: "k", at: "2026-12-10T10:00:00Z" }];
  assert.throws(() => answerSelf({ ...base, payments: bad, kind: "balance" }), /unknown payment kind wire/);
});

test("the orders passed in are scoped to the customer's shop", () => {
  const foreignShop = [...orders, { id: "ord-x", shopId: "shop-2", customerId: "cust-104", totalUsd: 5000, status: "unpaid", createdAt: "2026-12-05T09:00:00Z" }];
  const out = answerSelf({ ...base, orders: foreignShop, kind: "balance" });
  assert.equal(out, "Your balance is ₹700.");
});

test("payments for another order are never counted against this customer's order", () => {
  const stray = [...payments, { orderId: "ord-ss9", kind: "refund", amountMinor: 50000, key: "x", at: "2026-12-12T10:00:00Z" }];
  const out = answerSelf({ ...base, payments: stray, kind: "order_status", orderId: "ord-ss1" });
  assert.ok(out.includes("paid ₹300, open ₹700"), out);
});

test("USD default and fmtMoney formatting for a USD shop", () => {
  const out = answerSelf({ customer: priya, orders: [orders[0]], payments: [], kind: "balance" });
  assert.equal(out, "Your balance is $1000.");
});

test("bad arguments are rejected with clear errors", () => {
  assert.throws(() => answerSelf({ ...base, kind: "refund_me" }), /unknown kind refund_me/);
  assert.throws(() => answerSelf({ kind: "balance", orders, payments }), /customer with id is required/);
  assert.throws(() => answerSelf({ ...base, orders: null, kind: "balance" }), /orders and payments must be arrays/);
});
