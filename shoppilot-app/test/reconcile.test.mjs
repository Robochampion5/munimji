import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReceipts, chooseOrder, autoKey, checkReceipt, promiseAfterReceipt } from "../src/reconcile.mjs";

const order = (id, customerId, createdAt, totalUsd) => ({ id, customerId, createdAt, totalUsd });
const recv = (orderId, amountMinor, key = "k") => ({ orderId, kind: "received", amountMinor, key });
const refund = (orderId, amountMinor) => ({ orderId, kind: "refund", amountMinor, key: `r-${amountMinor}` });
const O1 = order("o1", "c1", "2026-12-17T09:00:00Z", 1200); // open 120000 minor
const base = { order: O1, payments: [], waiting: [], receipts: [] };

test("checkReceipt: exactly the open amount is allowed", () => {
  assert.equal(checkReceipt({ ...base, amountMinor: 120000, key: "a" }), undefined);
});

test("checkReceipt: one minor unit over the open balance is refused", () => {
  const reason = checkReceipt({ ...base, amountMinor: 120001, key: "a" });
  assert.match(reason, /open balance/);
  assert.match(reason, /1200/);
});

test("checkReceipt: zero, negative, fractional and string amounts are refused", () => {
  assert.equal(checkReceipt({ ...base, amountMinor: 0, key: "a" }), "amount must be positive");
  assert.equal(checkReceipt({ ...base, amountMinor: -5, key: "a" }), "amount must be positive");
  assert.match(checkReceipt({ ...base, amountMinor: 500.5, key: "a" }), /whole number/);
  assert.match(checkReceipt({ ...base, amountMinor: "50000", key: "a" }), /whole number/);
});

test("checkReceipt: missing key and missing order", () => {
  assert.equal(checkReceipt({ ...base, amountMinor: 100, key: "" }), "idempotency key is required");
  assert.throws(() => checkReceipt({ ...base, order: undefined, amountMinor: 100, key: "a" }), /needs an order/);
});

test("checkReceipt: same key in receipts is a duplicate", () => {
  const reason = checkReceipt({ ...base, amountMinor: 100, key: "pay-1", receipts: [{ key: "pay-1" }] });
  assert.equal(reason, "duplicate: key pay-1 already used");
});

test("checkReceipt: receipts store object (createReceipts) is accepted", () => {
  const dir = mkdtempSync(join(tmpdir(), "khata-rc-"));
  try {
    const store = createReceipts(dir);
    store.add({ orderId: "o1", customerId: "c1", amountMinor: 100, key: "pay-9", at: "2026-12-18T09:00:00Z", source: "owner" });
    assert.match(checkReceipt({ ...base, amountMinor: 100, key: "pay-9", receipts: store }), /duplicate/);
    assert.equal(checkReceipt({ ...base, amountMinor: 100, key: "pay-10", receipts: store }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkReceipt: pending waiting requests reduce the open balance", () => {
  const waiting = [{ amountMinor: 100000, key: "w1" }];
  assert.match(checkReceipt({ ...base, waiting, amountMinor: 30000, key: "a" }), /open balance of 200/);
  assert.equal(checkReceipt({ ...base, waiting, amountMinor: 20000, key: "a" }), undefined);
  assert.match(checkReceipt({ ...base, waiting, amountMinor: 20001, key: "a" }), /open balance/);
});

test("checkReceipt: same key in waiting is a duplicate", () => {
  const waiting = [{ amountMinor: 10, key: "k" }];
  assert.match(checkReceipt({ ...base, waiting, amountMinor: 100, key: "k" }), /duplicate/);
});

test("checkReceipt: paid order refuses any amount, refund re-opens it", () => {
  const paidPay = [recv("o1", 120000)];
  assert.match(checkReceipt({ order: O1, payments: paidPay, waiting: [], receipts: [], amountMinor: 1, key: "a" }), /open balance of 0/);
  const refunded = [...paidPay, refund("o1", 2000)];
  assert.equal(checkReceipt({ order: O1, payments: refunded, waiting: [], receipts: [], amountMinor: 2000, key: "a" }), undefined);
  assert.match(checkReceipt({ order: O1, payments: refunded, waiting: [], receipts: [], amountMinor: 2001, key: "a" }), /open balance/);
});

test("checkReceipt: payments on another order do not count", () => {
  const other = [recv("o2", 120000)];
  assert.equal(checkReceipt({ order: O1, payments: other, waiting: [], receipts: [], amountMinor: 120000, key: "a" }), undefined);
});

test("chooseOrder: no orderId picks the oldest open order", () => {
  const orders = [order("o2", "c1", "2026-12-17T09:00:00Z", 900), order("o1", "c1", "2026-12-05T09:00:00Z", 400)];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [] }).order.id, "o1");
});

test("chooseOrder: explicit orderId must belong to the customer", () => {
  const orders = [order("o1", "c1", "2026-12-05T09:00:00Z", 400), order("o3", "c2", "2026-12-05T09:00:00Z", 400)];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [], orderId: "o3" }).error, "that order is not yours");
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [], orderId: "zz" }).error, "that order is not yours");
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [], orderId: "o1" }).order.id, "o1");
});

test("chooseOrder: open promise order wins over the oldest order", () => {
  const orders = [order("o1", "c1", "2026-12-05T09:00:00Z", 400), order("o2", "c1", "2026-12-17T09:00:00Z", 900)];
  const promises = [{ customerId: "c1", orderId: "o2", status: "confirmed", madeAt: "2026-12-18T09:00:00Z" }];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [], promises }).order.id, "o2");
  const kept = [{ ...promises[0], status: "kept" }];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [], promises: kept }).order.id, "o1");
});

test("chooseOrder: promise on a paid order is skipped", () => {
  const orders = [order("o1", "c1", "2026-12-05T09:00:00Z", 400), order("o2", "c1", "2026-12-17T09:00:00Z", 900)];
  const promises = [{ customerId: "c1", orderId: "o2", status: "partial", madeAt: "2026-12-18T09:00:00Z" }];
  const payments = [recv("o2", 90000)];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments, promises }).order.id, "o1");
});

test("chooseOrder: nothing open is an error", () => {
  const orders = [order("o1", "c1", "2026-12-05T09:00:00Z", 400)];
  assert.equal(chooseOrder({ customerId: "c1", orders, payments: [recv("o1", 40000)] }).error, "no open balance for this customer");
  assert.equal(chooseOrder({ customerId: "c9", orders, payments: [] }).error, "no open balance for this customer");
});

test("autoKey is deterministic", () => {
  assert.equal(autoKey("o1", 50000), "auto-rec-o1-50000");
  assert.equal(autoKey("o1", 50000), autoKey("o1", 50000));
});

test("createReceipts: add persists, keyUsed works, duplicate and bad amounts throw", () => {
  const dir = mkdtempSync(join(tmpdir(), "khata-rc-"));
  try {
    const store = createReceipts(dir);
    assert.deepEqual(store.all(), []);
    const saved = store.add({ orderId: "o1", customerId: "c1", amountMinor: 5000, key: "k1", at: "2026-12-18T09:00:00Z", source: "owner" });
    assert.equal(saved.kind, "received");
    assert.equal(store.keyUsed("k1"), true);
    assert.equal(store.keyUsed("k2"), false);
    assert.throws(() => store.add({ orderId: "o1", customerId: "c1", amountMinor: 100, key: "k1" }), /duplicate: key k1/);
    assert.throws(() => store.add({ orderId: "o1", customerId: "c1", amountMinor: 0, key: "k2" }), /positive whole number/);
    assert.throws(() => store.add({ orderId: "o1", customerId: "c1", amountMinor: 1.5, key: "k3" }), /positive whole number/);
    assert.throws(() => store.add({ orderId: "o1", customerId: "c1", amountMinor: 100 }), /key is required/);
    const reopened = createReceipts(dir);
    assert.equal(reopened.all().length, 1);
    assert.equal(reopened.keyUsed("k1"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("promiseAfterReceipt: partial when the promise is not covered", () => {
  const promise = { amountUsd: 800 };
  assert.equal(promiseAfterReceipt({ promise, order: O1, payments: [recv("o1", 50000)] }), "partial");
});

test("promiseAfterReceipt: kept when the promised amount is covered, even with balance left", () => {
  const promise = { amountUsd: 800 };
  assert.equal(promiseAfterReceipt({ promise, order: O1, payments: [recv("o1", 80000)] }), "kept");
});

test("promiseAfterReceipt: kept when the order is fully paid", () => {
  assert.equal(promiseAfterReceipt({ promise: { amountUsd: 1200 }, order: O1, payments: [recv("o1", 120000)] }), "kept");
});

test("promiseAfterReceipt: refunds reduce what is covered", () => {
  const payments = [recv("o1", 90000), refund("o1", 20000)];
  assert.equal(promiseAfterReceipt({ promise: { amountUsd: 800 }, order: O1, payments }), "partial");
});
