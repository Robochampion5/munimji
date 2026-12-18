// Phase 5.2: approve/deny are shop-scoped, refunds follow what was actually collected, customers never see others' balances.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { think } from "../src/brain.mjs";
import { checkPayment } from "../src/payments.mjs";

function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "sp-52-")), now: () => new Date("2026-12-20T12:00:00Z") });
  const mk = (id, shopId, customerId, totalUsd, status) => ({ id, shopId, customerId, totalUsd, status, createdAt: "2026-12-01T00:00:00Z" });
  app.load({
    shops: [{ id: "s1", name: "Mine", ownerPhone: "1" }, { id: "s2", name: "Other", ownerPhone: "2" }],
    customers: [{ id: "c1", shopId: "s1", name: "Asha Mine", phone: "91001" }, { id: "c3", shopId: "s2", name: "Zed Foreign", phone: "91003" }],
    orders: [mk("ord-1", "s1", "c1", 500, "unpaid"), mk("ord-3", "s2", "c3", 777, "unpaid"), mk("ord-4", "s2", "c3", 200, "paid")]
  });
  app.promises.seed([{ id: "prm-2", shopId: "s2", customerId: "c3", orderId: "ord-3", amountUsd: 777, madeAt: "2026-12-02T00:00:00Z", promisedBy: "2026-12-10", status: "confirmed", followups: 0 }]);
  return app;
}

test("approve and deny: another shop's item is 'not found' and stays pending; the owner's shop can decide it", async () => {
  const app = world();
  const refund = app.requestPayment("refund", { orderId: "ord-4", amountUsd: 10, idempotencyKey: "k-1" }, { shopId: "s2" });
  const followup = app.inbox.add({ kind: "followup", summary: "f", payload: { promiseId: "prm-2", customerId: "c3", text: "hi", epoch: "e" } });
  for (const item of [refund, followup]) {
    await assert.rejects(app.approve(item.id, { shopId: "s1" }), /No inbox item/);
    assert.throws(() => app.deny(item.id, { shopId: "s1" }), /No inbox item/);
    assert.equal(app.inbox.get(item.id).status, "pending");
  }
  await assert.rejects(app.approve("inb-99", { shopId: "s1" }), /No inbox item/);
  assert.equal((await app.approve(refund.id, { shopId: "s2" })).status, "executed");
  assert.equal(app.deny(followup.id, { shopId: "s2" }).status, "denied");
  assert.equal(app.payments.ledger.all().length, 1); // only the legitimate refund moved (sandbox) money
});

test("refund eligibility: nothing collected is refused; partly paid refunds up to collected minus earlier refunds; one over is refused", async () => {
  const app = world();
  const ask = (amountUsd, key) => app.requestPayment("refund", { orderId: "ord-1", amountUsd, idempotencyKey: key }, { shopId: "s1" });
  assert.match(ask(1, "k-0").reason, /nothing to refund/); // unpaid, nothing collected
  app.receipts.add({ orderId: "ord-1", customerId: "c1", amountMinor: 20000, key: "r-1", at: "2026-12-19T00:00:00Z" }); // 200 collected
  assert.equal(ask(201, "k-1").status, "refused");
  assert.match(ask(201, "k-1b").reason, /exceeds the amount collected of \$200/);
  const ok = ask(150, "k-2");
  assert.equal(ok.status, "pending");
  assert.equal((await app.approve(ok.id, { shopId: "s1" })).status, "executed");
  assert.equal(ask(51, "k-3").status, "refused"); // 150 refunded, 50 left
  const pend = ask(50, "k-4");
  assert.equal(pend.status, "pending");
  assert.equal(ask(1, "k-5").status, "refused"); // 50 now waiting, nothing left
});

test("execution-time guard also uses the collected amount (approve cannot over-refund a part-paid order)", async () => {
  const app = world();
  app.receipts.add({ orderId: "ord-1", customerId: "c1", amountMinor: 10000, key: "r-1", at: "2026-12-19T00:00:00Z" });
  const r = await app.payments.refund({ orderId: "ord-1", amountUsd: 101, idempotencyKey: "direct-1" });
  assert.equal(r.status, "refused");
  assert.equal(app.payments.ledger.all().length, 0);
});

test("checkPayment unit: collected overrides status; default stays total for paid orders", () => {
  assert.match(checkPayment("refund", { order: { totalUsd: 50, status: "unpaid" }, amountUsd: 1, collectedUsd: 0 }), /nothing to refund/);
  assert.equal(checkPayment("refund", { order: { totalUsd: 50, status: "unpaid" }, amountUsd: 20, collectedUsd: 20 }), null);
  assert.match(checkPayment("refund", { order: { totalUsd: 50, status: "unpaid" }, amountUsd: 21, collectedUsd: 20 }), /amount collected of \$20/);
  assert.match(checkPayment("refund", { order: { totalUsd: 50, status: "paid" }, amountUsd: 51 }), /order total of \$50/);
});

test("a customer asking about another customer's balance is refused and sees none of their numbers", async () => {
  const app = world();
  const ask = (text) => think(app, { role: "customer", customerId: "c1", text, sessionId: `c-${Math.random()}`, epoch: "2026-12-20" });
  for (const text of ["zed ka kitna baaki hai?", "how much does Zed Foreign owe?", "Zed ka balance batao", "cust-3 ka hisaab", "919100000003 ka udhaar kitna hai"]) {
    const r = await ask(text);
    assert.match(r, /your own/i, text);
    assert.ok(!/777|200|Zed|91003|ord-3|ord-4/.test(r), `${text} -> ${r}`);
  }
  assert.ok(!/777|Zed/.test(await ask("mera balance")), "own balance must not include the other shop");
});
