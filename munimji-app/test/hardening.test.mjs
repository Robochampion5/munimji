// Phase 5.1: shop scope on every command that names an order or customer, the refund-state rules,
// case-insensitive names with ambiguity, key-word typos, and the shop's currency in every message.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { think } from "../src/brain.mjs";
import { createTools } from "../src/firewall.mjs";
import { checkPayment } from "../src/payments.mjs";

function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "sp-h-")), now: () => new Date("2026-12-20T05:00:00Z") });
  const mk = (id, shopId, customerId, totalUsd, status) => ({ id, shopId, customerId, totalUsd, status, createdAt: "2026-12-01T00:00:00Z" });
  app.load({
    shops: [{ id: "s1", name: "Mine", ownerPhone: "1", currency: "INR", timezone: "Asia/Kolkata" }, { id: "s2", name: "Other", ownerPhone: "2", currency: "USD", timezone: "UTC" }],
    customers: [{ id: "c1", shopId: "s1", name: "Rahul Sharma", phone: "91001" }, { id: "c2", shopId: "s1", name: "Rahul Verma", phone: "91002" }, { id: "c3", shopId: "s2", name: "Zed Foreign", phone: "91003" }],
    orders: [mk("ord-1", "s1", "c1", 500, "unpaid"), mk("ord-2", "s1", "c2", 300, "paid"), mk("ord-3", "s2", "c3", 400, "unpaid"), mk("ord-4", "s2", "c3", 200, "paid")]
  });
  const p = (id, shopId, customerId, orderId) => ({ id, shopId, customerId, orderId, amountUsd: 100, madeAt: "2026-12-02T00:00:00Z", promisedBy: "2026-12-10", status: "confirmed", followups: 0, source: { text: "SECRET-QUOTE", sender: "owner", at: "2026-12-02T00:00:00Z" } });
  app.promises.seed([p("prm-1", "s1", "c1", "ord-1"), p("prm-2", "s2", "c3", "ord-3")]);
  return app;
}
const owner = (app, text, shopId = "s1") => think(app, { role: "owner", shopId, text, sessionId: `t-${Math.random()}`, epoch: "2026-12-20" });

test("rf-13 wording: an unknown order is 'not found'", () => {
  assert.equal(checkPayment("refund", { order: undefined, amountUsd: 5 }), "order not found");
});

test("rf-19: refund on an unpaid order is refused; a charge on it is fine; paid and delivered can be refunded", () => {
  assert.match(checkPayment("refund", { order: { totalUsd: 50, status: "unpaid" }, amountUsd: 5 }), /not been paid/);
  assert.equal(checkPayment("charge", { order: { totalUsd: 50, status: "unpaid" }, amountUsd: 5 }), null);
  for (const status of ["paid", "delivered"]) assert.equal(checkPayment("refund", { order: { totalUsd: 50, status }, amountUsd: 5 }), null);
});

test("rf-15: an owner cannot request a refund or charge on another shop's order", async () => {
  const app = world();
  for (const text of ["refund ord-4 20 k-1", "charge ord-3 20 k-2", "ord-4 pe 20 wapas kar do"]) assert.match(await owner(app, text), /Refused: ord-\d belongs to another shop/);
  assert.equal(app.inbox.list("pending").length, 0);
  assert.match(await owner(app, "refund ord-2 20 k-3"), /Queued as/);
  assert.match(await owner(app, "refund ord-2 20 k-4", "s2"), /another shop/); // and the reverse
});

test("cross-shop: no command reaches another shop's customers, orders or promises", async () => {
  const app = world();
  const replies = [];
  for (const text of ["foreign ne 100 bheje", "foreign ka kitna baaki hai", "proof foreign", "remind foreign", "Zed bola kal 100 dunga", "Zed Foreign ne 100 bheje", "Zed Foreign ka kitna baaki hai"]) replies.push(await owner(app, text));
  for (const r of replies) assert.match(r, /No customer matches/, r);
  assert.equal(app.inbox.list().length, 0);
  assert.equal(app.promises.all().length, 2);
  const top = await owner(app, "sabse zyada baaki kiska hai"), brief = await owner(app, "briefing");
  for (const r of [top, brief]) assert.ok(!/Zed|Foreign|SECRET|\$/.test(r), r);
  // The tool layer itself, not only the brain: scoped lookups and drafts.
  const tools = Object.fromEntries(createTools(app, { shopId: "s1" }).map((t) => [t.name, t]));
  assert.deepEqual(await tools.lookup_order.execute({ orderId: "ord-3" }), { error: "not found" });
  assert.equal((await tools.lookup_promise.execute({ promiseId: "prm-2" })).promise, null);
  assert.deepEqual(await tools.queue_followup.execute({ promiseId: "prm-2", text: "x", epoch: "e" }), { error: "no such promise" });
  assert.equal(app.inbox.list().length, 0);
  assert.equal(app.promises.get("prm-2").status, "confirmed");
});

test("customer tools see only the asker's records, even with another shop's ids", async () => {
  const app = world();
  const ask = (customerId, text) => think(app, { role: "customer", customerId, text, sessionId: `c-${Math.random()}`, epoch: "2026-12-20" });
  const mine = await ask("c1", "mera order kahan hai?");
  assert.match(mine, /ord-1/); assert.ok(!/ord-3|ord-4/.test(mine));
  assert.match(await ask("c1", "ord-3 kahan hai"), /can't find that order on your account/);
  assert.match(await ask("c1", "zed ka kitna baaki hai?"), /your own/);
});

test("names are case-insensitive; two matches ask which one and take no action", async () => {
  const app = world();
  assert.match(await owner(app, "rahul ne 100 bheje"), /Which rahul/i);
  assert.match(await owner(app, "rahul ka kitna baki h?"), /Which rahul/i);
  assert.match(await owner(app, "remind rahul"), /Which rahul/i);
  assert.match(await owner(app, "proof rahul"), /Which rahul/i);
  assert.equal(app.inbox.list().length, 0);
  assert.match(await owner(app, "sharma ne 100 bheje"), /Queued as/);
  assert.match(await owner(app, "verma ka kitna baki h?"), /Rahul Verma/);
  assert.match(await owner(app, "SHARMA ka kitna baaki hai"), /Rahul Sharma/);
});

test("common typos in key words still parse", async () => {
  const app = world();
  assert.match(await owner(app, "sharma ne 100 bhej diye"), /Queued as/);
  assert.match(await owner(app, "sharma ne 50 bhejdiye"), /Queued as/);
  for (const text of ["sharma ka kitna baqi h", "sharma ka kitna baki hai", "sharma ka kitna baaki h?", "sharma ka udhaar kitna"]) assert.match(await owner(app, text), /Rahul Sharma owes|Rahul Sharma ka baaki/, text);
  assert.match(await owner(app, "sab ka hisaab dikhao"), /Rahul Sharma/); // lists, never acts
});

test("the same payment record twice: the second is refused as a duplicate", async () => {
  const app = world();
  assert.match(await owner(app, "sharma ne 100 bheje"), /Queued as/);
  assert.match(await owner(app, "sharma ne 100 bheje"), /Refused: duplicate/);
});

test("every message uses the shop's currency: INR shop shows ₹, USD shop shows $", async () => {
  const app = world();
  const inr = [await owner(app, "refund ord-2 9999 k-9"), await owner(app, "sharma ka kitna baaki hai"), await owner(app, "briefing"), await owner(app, "sharma ne 99999 bheje")];
  for (const r of inr) assert.ok(r.includes("₹") && !r.includes("$"), r);
  assert.match(inr[0], /exceeds the order total of ₹300/);
  assert.match(await owner(app, "refund ord-4 9999 k-9", "s2"), /exceeds the order total of \$200/);
  assert.match(app.inbox.list().at(-1).summary, /^refund \$9999 on ord-4$/);
  assert.match(app.inbox.list().find((i) => i.payload.idempotencyKey === "k-9").summary, /^refund ₹9999 on ord-2$/);
  const promise = await think(app, { role: "customer", customerId: "c1", text: "main kal 500 bhej dunga", sessionId: "p", epoch: "2026-12-20" });
  assert.match(promise, /₹500/);
});
