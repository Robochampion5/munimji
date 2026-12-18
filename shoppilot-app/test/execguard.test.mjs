// Execution-time guard and crash-resume through the app: queued requests bypass the request-time check on purpose,
// so approve() must refuse whatever would push the order over its total or replay a completed key.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createApp } from "../src/app.mjs";
import { createPaymentAdapter, createPayments } from "../src/payments.mjs";

const CRASH_CHILD = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "crash-child.mjs");
const dirs = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), "eg-"));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function freshApp(dir = tmp()) {
  const app = createApp({ dir, now: () => new Date("2026-12-18T00:00:00Z") });
  app.load({
    shops: [{ id: "shop-1", name: "s", ownerPhone: "0" }],
    customers: [{ id: "cust-1", shopId: "shop-1", name: "A B", phone: "1" }],
    orders: [{ id: "ord-1", shopId: "shop-1", customerId: "cust-1", totalUsd: 100, status: "delivered", createdAt: "2026-11-01T00:00:00Z" }]
  });
  return app;
}
const queued = (kind, key, amountUsd) => ({ kind, payload: { orderId: "ord-1", amountUsd, idempotencyKey: key } });
const bankKeys = (adapter, op) => adapter.bank.all().filter((e) => e.op === op).map((e) => e.key);

test("two pending refunds of $60 on a $100 order: second approval is refused, bank holds one refund", async () => {
  const app = freshApp();
  const a = app.inbox.add(queued("refund", "k1", 60));
  const b = app.inbox.add(queued("refund", "k2", 60));
  assert.equal(app.inbox.get(a.id).status, "pending");
  assert.equal(app.inbox.get(b.id).status, "pending");

  const first = await app.approve(a.id);
  assert.equal(first.status, "executed");

  const second = await app.approve(b.id);
  assert.equal(second.status, "failed");
  assert.equal(second.result.status, "refused");
  assert.match(second.result.reason, /exceeds the order total/);

  assert.deepEqual(bankKeys(app.payments.adapter, "refund"), ["k1"]);
});

test("two pending charges of $60 on a $100 order: second approval is refused, bank holds one charge", async () => {
  const app = freshApp();
  // A charge needs money still open, so this order is unpaid (a delivered one counts as fully collected).
  app.load({ ...app.data(), orders: app.data().orders.map((o) => ({ ...o, status: "unpaid" })) });
  const a = app.inbox.add(queued("charge", "c1", 60));
  const b = app.inbox.add(queued("charge", "c2", 60));

  const first = await app.approve(a.id);
  assert.equal(first.status, "executed");

  const second = await app.approve(b.id);
  assert.equal(second.status, "failed");
  assert.equal(second.result.status, "refused");
  assert.match(second.result.reason, /exceeds the order total/);

  assert.deepEqual(bankKeys(app.payments.adapter, "charge"), ["c1"]);
});

test("pending request whose key already completed is blocked at approval", async () => {
  const app = freshApp();
  const done = await app.payments.refund({ orderId: "ord-1", amountUsd: 20, idempotencyKey: "dup" });
  assert.equal(done.ok, true);

  const again = app.inbox.add(queued("refund", "dup", 20));
  const item = await app.approve(again.id);
  assert.equal(item.status, "failed");
  assert.equal(item.result.status, "duplicate_blocked");
  assert.deepEqual(bankKeys(app.payments.adapter, "refund"), ["dup"]);
});

test("crash at afterBank: resume still produces exactly one bank charge, replay is blocked", async () => {
  const dir = tmp();
  const reqObj = { idempotencyKey: "k", orderId: "o1", amountUsd: 50, orderTotalUsd: 100 };
  const child = spawnSync(process.execPath, [CRASH_CHILD, dir, "charge", "afterBank", JSON.stringify(reqObj)]);
  assert.equal(child.signal, "SIGKILL");

  const adapter = createPaymentAdapter({ dir, env: {} });
  const payments = createPayments({ dir, adapter, getOrder: () => ({ totalUsd: 100 }) });
  const resumed = await payments.charge({ idempotencyKey: "k", orderId: "o1", amountUsd: 50 }, { staleAfterMs: 0 });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, "resumed");

  const replay = await payments.charge({ idempotencyKey: "k", orderId: "o1", amountUsd: 50 });
  assert.equal(replay.status, "duplicate_blocked");
  assert.deepEqual(bankKeys(adapter, "charge"), ["k"]);
});
