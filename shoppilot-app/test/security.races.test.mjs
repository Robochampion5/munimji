// Parallel requests against the real HTTP server and the real sim: double approve, duplicate idempotency keys,
// refund and charge in parallel. Each test checks that money state stays consistent. Localhost only, port 0.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createSim } from "../src/ui/sim.mjs";
import { startUi } from "../src/ui/server.mjs";
import { jsonFile } from "../src/store.mjs";

let sim, server, base;

before(async () => {
  sim = createSim({ rateLimit: null });
  ({ server, url: base } = await startUi({ sim, port: 0 }));
});
after(() => new Promise((r) => server.close(r)));

const post = async (path, body = {}) => {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-shoppilot-token": server.token }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const get = async (path) => {
  const r = await fetch(base + path);
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const app = () => sim._world().app;
const ledgerFor = (orderId) => app().payments.ledger.all().filter((e) => e.orderId === orderId);

async function reset() {
  await post("/api/reset");
  await post("/api/session/shop", { shopId: "shop-in" });
}

test("races: the same approve sent 10 times at once executes exactly once", async () => {
  await reset();
  await post("/api/chat/owner", { text: "refund ord-34 100 race-key-1" });
  const { body } = await get("/api/inbox?status=pending");
  const item = body.items.find((i) => i.kind === "refund");
  assert.ok(item, "a pending refund exists");

  const results = await Promise.all(Array.from({ length: 10 }, () => post(`/api/inbox/${item.id}/approve`)));
  const ok = results.filter((r) => r.status === 200);
  const rest = results.filter((r) => r.status !== 200);
  assert.equal(ok.length, 1, `exactly one 200, got ${results.map((r) => r.status).join(",")}`);
  for (const r of rest) assert.ok([404, 409].includes(r.status), `other answers are 404 or 409, got ${r.status}`);
  assert.equal(ledgerFor("ord-34").filter((e) => e.key === "race-key-1").length, 1, "one sandbox refund row");
});

test("races: the same idempotency key sent as 5 parallel chat messages gives at most one executed item", async () => {
  await reset();
  const replies = await Promise.all(Array.from({ length: 5 }, () => post("/api/chat/owner", { text: "refund ord-34 100 dup-race-1" })));
  assert.ok(replies.every((r) => r.status === 200), "every message is answered");
  const { body } = await get("/api/inbox?status=all");
  const live = body.items.filter((i) => i.kind === "refund" && i.key === "dup-race-1" && ["pending", "approved", "executed"].includes(i.status));
  assert.ok(live.length <= 1, `at most one live item, got ${live.length}`);

  for (const i of body.items.filter((x) => x.status === "pending")) await post(`/api/inbox/${i.id}/approve`);
  const rows = ledgerFor("ord-34").filter((e) => e.key === "dup-race-1");
  assert.ok(rows.length <= 1, `at most one ledger row for the key, got ${rows.length}`);
});

test("races: a refund and a charge on one order sent in parallel leave refunds at or below collected", async () => {
  await reset();
  await Promise.all([
    post("/api/chat/owner", { text: "refund ord-34 300 par-r-1" }),
    post("/api/chat/owner", { text: "charge ord-34 200 par-c-1" })
  ]);
  const { body } = await get("/api/inbox?status=pending");
  await Promise.all(body.items.map((i) => post(`/api/inbox/${i.id}/approve`)));
  const view = app().paymentsView().filter((e) => e.orderId === "ord-34");
  const refunded = view.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amountMinor, 0);
  const collected = view.filter((e) => e.kind !== "refund").reduce((s, e) => s + e.amountMinor, 0);
  assert.ok(refunded <= collected, `refunded ${refunded} vs collected ${collected}`);
});

test("races: POST without the simulator token is refused", async () => {
  await reset();
  const r = await fetch(base + "/api/session/customer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId: "cust-r" }) });
  assert.equal(r.status, 403, "token missing");
});

test("races: the token page meta tag exists when served", async () => {
  const r = await fetch(base + "/");
  const html = await r.text();
  assert.match(html, /<meta name="shoppilot-token" content="[0-9a-f]{64}">/);
});

test("races: state files are private (0600), not world-readable", async () => {
  await reset();
  await post("/api/chat/owner", { text: "refund ord-34 10 mode-check" });
  const inbox = join(app().dir, "inbox.json");
  assert.ok(existsSync(inbox));
  assert.equal(statSync(inbox).mode & 0o077, 0, `mode ${(statSync(inbox).mode & 0o777).toString(8)}`);
});

test("races: state directory and files created by store.mjs are private", () => {
  const d = mkdtempSync(join(tmpdir(), "shoppilot-sec-races-"));
  try {
    const file = join(d, "sub", "x.json");
    jsonFile(file, {}).write({ a: 1 });
    assert.equal(statSync(join(d, "sub")).mode & 0o077, 0, "directory is 0700");
    assert.equal(statSync(file).mode & 0o077, 0, "file is 0600");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
