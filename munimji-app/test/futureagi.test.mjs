import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { caseSpans } from "../evals/portal.mjs";
import { createApp } from "../src/app.mjs";
import { createFirewall } from "../src/firewall.mjs";
import { futureAgiConfig, liveTrace, startTracing, traced } from "../src/futureagi.mjs";
import { createGateway } from "../src/gateway.mjs";
import { createSim } from "../src/ui/sim.mjs";

const CFG = futureAgiConfig({ FI_API_KEY: "test-api-key", FI_SECRET_KEY: "test-secret-key" }, "/nonexistent");
const realFetch = globalThis.fetch;
let posts, status;
beforeEach(() => {
  posts = []; status = 200;
  globalThis.fetch = async (url, init) => { posts.push({ url, init, spans: JSON.parse(init.body).resourceSpans[0].scopeSpans[0].spans }); return new Response("{}", { status }); };
});
afterEach(() => { startTracing(null); globalThis.fetch = realFetch; });

const attr = (s, k) => s.attributes.find((a) => a.key === k)?.value.stringValue;
const names = (p) => p.spans.map((s) => s.name);
function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "munimji-fi-")), now: () => new Date("2026-12-17T10:00:00Z") });
  app.seed();
  const gw = createGateway(app);
  gw.linkOwners();
  for (const c of app.data().customers) gw.identity.link({ platform: app.channel.platform, platformUserId: c.phone, accountId: `customer:${c.id}`, userName: c.name });
  return { app, gw, owner: (ord) => app.data().shops.find((s) => s.id === app.order(ord).shopId).ownerPhone };
}
async function session() {
  const { app, gw, owner } = world(), r = app.data().refundRequests.find((x) => x.id === "rfd-3");
  const replies = [];
  replies.push((await gw.receive(owner(r.orderId), `refund ${r.orderId} ${r.amountUsd} k1`)).reply);
  replies.push((await gw.receive(owner(r.orderId), `refund ${r.orderId} 999999 k2`)).reply);
  replies.push((await app.approve(app.inbox.list("pending")[0].id)).status);
  return { replies, ledger: app.payments.ledger.all().length };
}

test("both keys are needed; an empty shell value wins over .env", () => {
  const env = join(mkdtempSync(join(tmpdir(), "munimji-fi-")), ".env");
  writeFileSync(env, "FI_API_KEY=a\nFI_SECRET_KEY=b\n");
  assert.ok(futureAgiConfig({}, env));
  assert.equal(futureAgiConfig({ FI_API_KEY: "" }, env), null);
  assert.equal(futureAgiConfig({ FI_API_KEY: "a" }, "/nonexistent"), null);
  assert.equal(futureAgiConfig({}, "/nonexistent"), null);
});

test("no keys: no trace on the app, no request; and Omega's own exporter stays off even with keys in the environment", async () => {
  assert.equal(process.env.OMEGA_FI_TRACING, "off");
  assert.equal(liveTrace(), undefined);
  process.env.FI_API_KEY = "test-api-key"; process.env.FI_SECRET_KEY = "test-secret-key";
  try { await session(); await new Promise((r) => setTimeout(r, 50)); } finally { delete process.env.FI_API_KEY; delete process.env.FI_SECRET_KEY; }
  assert.equal(posts.length, 0);
});

test("a message exports message, proposal, firewall and guard; an approval exports its decision; behaviour is unchanged", async () => {
  const bare = await session();
  startTracing(CFG);
  assert.deepEqual(await session(), bare);
  assert.equal(posts.length, 3);
  const [ok, refused, approval] = posts;
  assert.equal(ok.url, "https://api.futureagi.com/tracer/v1/traces");
  assert.deepEqual(names(ok), ["owner message", "brain proposal", "firewall: request_refund", "tool: request_refund", "guard: request_refund"]);
  assert.equal(attr(ok.spans[2], "munimji.decision"), "allowed");
  assert.equal(attr(ok.spans[4], "munimji.decision"), "queued");
  assert.equal(attr(refused.spans[4], "munimji.decision"), "refused");
  assert.match(attr(refused.spans[4], "munimji.reason"), /exceeds/);
  assert.deepEqual(names(approval), ["owner decision", "approval: approve"]);
  assert.equal(attr(approval.spans[1], "munimji.decision"), "executed");
  assert.equal(attr(approval.spans[1], "munimji.inboxId"), attr(ok.spans[4], "munimji.inboxId")); // links the approval to its request
  for (const p of posts) for (const s of p.spans.slice(1)) assert.equal(s.parentSpanId, p.spans[0].spanId);
});

test("a firewall denial is reported and still denies", async () => {
  startTracing(CFG);
  const { app } = world();
  const d = await traced(app, { slot: "customer", input: "x" }, () => createFirewall({ role: "customer", trace: app.trace }).authorize({ toolName: "issue_refund", arguments: {} }));
  assert.equal(d.allowed, false);
  assert.equal(attr(posts[0].spans.find((s) => s.name === "firewall: issue_refund"), "munimji.decision"), "denied");
});

test("phone numbers and keys never appear in an exported body; content can be switched off", async () => {
  startTracing(CFG);
  const { gw, app } = world();
  await gw.receive(app.customer("cust-1").phone, "I prefer calls on 919812345678");
  assert.ok(!/919812345678|test-(api|secret)-key/.test(posts[0].init.body));
  assert.ok(posts[0].init.body.includes("5678"));
  startTracing({ ...CFG, content: false });
  await gw.receive(app.customer("cust-1").phone, "I prefer evenings");
  assert.ok(!/evenings|input\.value|output\.value/.test(posts[1].init.body));
});

test("concurrent messages keep their own traces", async () => {
  startTracing(CFG);
  const { app, gw } = world(), [a, b] = app.data().customers;
  await Promise.all([gw.receive(a.phone, "I prefer mornings"), gw.receive(b.phone, "I prefer evenings")]);
  assert.equal(posts.length, 2);
  for (const p of posts) assert.ok(/mornings/.test(p.init.body) !== /evenings/.test(p.init.body));
});

test("a failing export never breaks a turn and its log line holds no key", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  startTracing(CFG);
  status = 401;
  const { replies } = await session();
  assert.equal(replies.at(-1), "executed");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(err.mock.callCount(), 3);
  assert.equal(err.mock.calls[0].arguments[0], "Future AGI tracing: HTTP 401");
});

test("eval cases carry our verdict, the failed checks and masked text", () => {
  const [s] = caseSpans([{ id: "x-1", category: "c", outcome: "answered", input: "call 919812345678", answer: "no", tools: ["a"], passed: false, score: 0.5, failed: ["says"] }], { run: "r", set: "main" });
  assert.equal(attr(s, "eval.verdict"), "fail");
  assert.equal(attr(s, "eval.failed_checks"), "says");
  assert.ok(!JSON.stringify(s).includes("919812345678"));
});

test("the simulator exports each turn once, including the owner's approval, and keeps the firewall decision", async () => {
  startTracing(CFG);
  const sim = createSim();
  await sim.send("owner", "Priya ne 300 bheje");
  const [item] = (await sim.inbox()).items;
  await sim.decide(item.id, "approve");
  assert.deepEqual(posts.map((p) => p.spans[0].name), ["owner message", "owner decision"]);
  assert.ok(names(posts[0]).includes("firewall: record_payment_received"));
  assert.ok(names(posts[1]).includes("approval: approve"));
});
