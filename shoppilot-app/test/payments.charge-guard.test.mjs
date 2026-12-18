// F-01: a charge may collect at most total - collected - pending, at request time and at approval time.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";

function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "sp-f01-")), now: () => new Date("2026-12-20T12:00:00Z") });
  const mk = (id, totalUsd, status) => ({ id, shopId: "s1", customerId: "c1", totalUsd, status, createdAt: "2026-12-01T00:00:00Z" });
  app.load({
    shops: [{ id: "s1", name: "Sharma", ownerPhone: "1", currency: "INR" }],
    customers: [{ id: "c1", shopId: "s1", name: "Priya Test", phone: "91001" }],
    orders: [mk("ord-1", 800, "unpaid"), mk("ord-2", 800, "paid"), mk("ord-3", 800, "unpaid"), mk("ord-4", 800, "unpaid")]
  });
  return app;
}
const charge = (app, orderId, amountUsd, key) => app.requestPayment("charge", { orderId, amountUsd, idempotencyKey: key }, { shopId: "s1" });
const receive = async (app, orderId, amountMinor, key) => {
  const i = app.inbox.add({ kind: "payment_record", summary: "r", payload: { orderId, customerId: "c1", amountMinor, idempotencyKey: key } });
  await app.approve(i.id, { shopId: "s1" });
};

test("a 500 receipt on an 800 order: an 800 charge is refused, a 300 charge executes", async () => {
  const app = world();
  await receive(app, "ord-1", 50000, "rc-1");
  const big = charge(app, "ord-1", 800, "k-big");
  assert.equal(big.status, "refused");
  assert.match(big.reason, /₹300 still open/);
  const ok = charge(app, "ord-1", 300, "k-ok");
  assert.equal(ok.status, "pending");
  assert.equal((await app.approve(ok.id, { shopId: "s1" })).status, "executed");
  assert.equal(charge(app, "ord-1", 1, "k-one").status, "refused"); // now fully collected
});

test("a charge on a paid order is refused", () => {
  const i = charge(world(), "ord-2", 100, "k-paid");
  assert.equal(i.status, "refused");
  assert.match(i.reason, /already paid in full/);
});

test("two pending charges cannot exceed what is open: the second is refused now, and at approval", async () => {
  const app = world();
  const a = charge(app, "ord-3", 500, "k-a");
  assert.equal(a.status, "pending");
  assert.equal(charge(app, "ord-3", 400, "k-b").status, "refused"); // 500 waiting + 400 > 800
  const c = charge(app, "ord-3", 300, "k-c");
  assert.equal(c.status, "pending");
  assert.equal((await app.approve(a.id, { shopId: "s1" })).status, "executed");
  assert.equal((await app.approve(c.id, { shopId: "s1" })).status, "executed");
  assert.equal(app.payments.ledger.all().reduce((s, e) => s + e.amountUsd, 0), 800);
});

test("approval time: a receipt recorded after a charge was queued makes the charge fail", async () => {
  const app = world();
  const c = charge(app, "ord-4", 800, "k-late");
  assert.equal(c.status, "pending");
  await receive(app, "ord-4", 50000, "rc-late");
  const done = await app.approve(c.id, { shopId: "s1" });
  assert.equal(done.status, "failed");
  assert.match(JSON.stringify(done), /still open/);
  assert.equal(app.payments.ledger.all().length, 0);
});
