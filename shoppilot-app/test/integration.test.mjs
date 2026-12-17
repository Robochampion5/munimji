import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signHmacHeader, WHATSAPP_SIGNATURE_HEADER } from "@omega/gateway";
import { createApp } from "../src/app.mjs";
import { createGateway } from "../src/gateway.mjs";
import { nightly } from "../src/nightly.mjs";
import { runDemo } from "../src/demo.mjs";
import { createWhatsApp } from "../src/whatsapp.mjs";
import { renderInbox } from "../src/web.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "sp-test-"));

test("offline demo runs end to end", async () => {
  const out = await runDemo({ dir: tmp(), log: () => {} });
  assert.equal(out.followup.status, "executed");
  assert.equal(out.refused.status, "refused");
  assert.match(out.refused.reason, /exceeds the order total/);
  assert.deepEqual([out.crash.r1.status, out.crash.r2.status, out.crash.r3.status], ["in_flight", "resumed", "duplicate_blocked"]);
  assert.equal(out.crash.bankCharges, 1);
  assert.equal(out.erasure.proof.remainingRecordsForCustomer, 0);
  assert.equal(out.erasure.proof.contentResidualInStore, false);
  assert.equal(JSON.parse(readFileSync(out.erasure.file, "utf8")).customerId, "cust-1");
});

test("a follow-up is only sent after approval, and approval is one-shot", async () => {
  const app = createApp({ dir: tmp(), now: () => new Date("2026-12-20T02:00:00Z") });
  app.seed();
  await nightly(app);
  const [item] = app.inbox.list("pending");
  assert.equal(app.channel.sent().length, 0);
  await app.approve(item.id);
  assert.equal(app.channel.sent().length, 1);
  await assert.rejects(app.approve(item.id), /already executed/);
  assert.equal(app.channel.sent().length, 1);
});

test("denied item sends nothing", async () => {
  const app = createApp({ dir: tmp(), now: () => new Date("2026-12-20T02:00:00Z") });
  app.seed();
  await nightly(app);
  app.deny(app.inbox.list("pending")[0].id);
  assert.equal(app.channel.sent().length, 0);
});

test("nightly runs once per night", async () => {
  const app = createApp({ dir: tmp(), now: () => new Date("2026-12-20T02:00:00Z") });
  app.seed();
  const first = await nightly(app);
  assert.ok(first.drafted.length >= 4);
  assert.equal((await nightly(app)).skipped, true);
  assert.equal(app.inbox.list("pending").length, first.drafted.length);
});

test("strangers get a code and cannot drive the bot; owner and approved customers can", async () => {
  const app = createApp({ dir: tmp() });
  app.seed();
  const gw = createGateway(app);
  gw.linkOwners();
  const c = app.customer("cust-1");
  const first = await gw.receive(c.phone, "I will pay $20 for ord-1 by 2026-12-30");
  assert.equal(first.status, "challenge");
  assert.equal(app.promises.all().length, 10);
  gw.approvePairing(/code is (\w+)/.exec(first.reply)[1]);
  const second = await gw.receive(c.phone, "I will pay $20 for ord-1 by 2026-12-30");
  assert.equal(second.status, "ok");
  assert.equal(app.promises.all().length, 11);
  const owner = await gw.receive(app.data().shops[0].ownerPhone, "refund ord-2 60 k");
  assert.equal(owner.status, "ok");
});

test("WhatsApp is disabled without env, and rejects unsigned/badly signed webhooks when enabled", async () => {
  const app = createApp({ dir: tmp() });
  app.seed();
  const gw = createGateway(app);
  const off = createWhatsApp({ env: {}, runner: gw.runner });
  assert.equal(off.enabled, false);
  assert.equal(off.missing.length, 4);

  const calls = [];
  const env = { WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_APP_SECRET: "s3cret", WHATSAPP_VERIFY_TOKEN: "v" };
  const fetch = async (url) => { calls.push(String(url)); return Response.json({ messages: [{ id: "x" }] }); };
  const wa = createWhatsApp({ env, runner: gw.runner, fetch });
  assert.equal(wa.enabled, true);
  const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: "15550001001", profile: { name: "A" } }], messages: [{ from: "15550001001", id: "w1", type: "text", text: { body: "hi" } }] } }] }] });
  const post = (headers) => wa.registry.handle({ platform: "whatsapp", rawBody: raw, header: (n) => headers[n.toLowerCase()] });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ [WHATSAPP_SIGNATURE_HEADER.toLowerCase()]: signHmacHeader("wrong", raw) })).status, 401);
  await wa.registry.settled();
  assert.deepEqual(calls, []);
  const good = await post({ [WHATSAPP_SIGNATURE_HEADER.toLowerCase()]: signHmacHeader("s3cret", raw) });
  assert.ok(good.status < 300);
  await wa.registry.settled();
  assert.ok(calls.some((u) => u.includes("graph.facebook.com")));
});

test("inbox page escapes content and lists pending items", () => {
  const html = renderInbox([{ id: "inb-1", kind: "followup", summary: "<script>x</script>", payload: { text: "hi" } }]);
  assert.ok(!html.includes("<script>x"));
  assert.match(html, /shoppilot approve inb-1/);
});
