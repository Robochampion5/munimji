import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { runDemo } from "../src/demo.mjs";
import { nightly } from "../src/nightly.mjs";

test("demo: every run-log step passes, including the Hinglish day in the life", async () => {
  const out = await runDemo({ dir: mkdtempSync(join(tmpdir(), "sp-")), log: () => {} });
  assert.equal(out.checks.length, 14);
  assert.deepEqual(out.checks.filter((c) => !c.ok), []);
});

test("quiet hours hold an approved follow-up until 09:00 shop time, then releaseHeld sends it", async () => {
  let clock = new Date("2026-12-20T16:30:00Z"); // 22:00 IST
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "sp-")), now: () => clock });
  app.load({ shops: [{ id: "s", name: "S", ownerPhone: "1", currency: "INR", timezone: "Asia/Kolkata" }], customers: [{ id: "c", shopId: "s", name: "Amit", phone: "2" }], orders: [{ id: "ord-1", shopId: "s", customerId: "c", totalUsd: 400, status: "unpaid", createdAt: "2026-12-01T00:00:00Z" }] });
  app.promises.seed([{ id: "prm-1", shopId: "s", customerId: "c", orderId: "ord-1", amountUsd: 400, madeAt: "2026-12-02T00:00:00Z", promisedBy: "2026-12-10", status: "confirmed", followups: 0 }]);
  const item = app.inbox.add({ kind: "followup", summary: "x", payload: { promiseId: "prm-1", customerId: "c", text: "hi" } });
  const held = await app.approve(item.id);
  assert.equal(held.status, "held");
  assert.equal(held.result.sendAfter, "2026-12-21T03:30:00.000Z");
  assert.equal(app.channel.sent().length, 0);
  assert.equal((await app.releaseHeld()).length, 0);
  clock = new Date("2026-12-21T03:31:00Z");
  assert.equal((await app.releaseHeld())[0].status, "executed");
  assert.equal(app.channel.sent().length, 1);
});

test("nightly returns a briefing per shop and sends nothing", async () => {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "sp-")), now: () => new Date("2026-12-20T05:00:00Z") });
  app.seed();
  const r = await nightly(app);
  assert.deepEqual(Object.keys(r.briefings).sort(), ["shop-1", "shop-2", "shop-3"]);
  assert.equal(app.channel.sent().length, 0);
});
