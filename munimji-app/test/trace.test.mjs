import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { think } from "../src/brain.mjs";
import { createTraceStore, traceTools } from "../src/trace.mjs";

const T0 = "2026-12-20T04:00:00Z";
const clock = () => new Date(T0);

// The Sharma Store world from src/demo.mjs (day in the life), on a fixed clock.
function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "s3-trace-")), now: clock });
  const shop = { id: "shop-in", name: "Sharma Store", ownerPhone: "919800000000", currency: "INR", timezone: "Asia/Kolkata", ownerLang: "hinglish" };
  const mkOrder = (id, customerId, totalUsd, status = "unpaid") => ({ id, shopId: shop.id, customerId, totalUsd, status, createdAt: "2026-12-05T09:00:00Z" });
  app.load({
    shops: [shop],
    customers: [["cust-r", "Rahul Sharma"], ["cust-p", "Priya Iyer"], ["cust-a", "Amit Gupta"]].map(([id, name]) => ({ id, shopId: shop.id, name, phone: `91${id}` })),
    orders: [mkOrder("ord-31", "cust-r", 1200), mkOrder("ord-32", "cust-p", 800), mkOrder("ord-33", "cust-a", 400), mkOrder("ord-34", "cust-r", 600, "paid")]
  });
  const prom = (id, customerId, orderId, amountUsd, promisedBy) => ({ id, shopId: shop.id, customerId, orderId, amountUsd, madeAt: "2026-12-10T09:00:00Z", promisedBy, status: "confirmed", followups: 0, source: { text: "", sender: "owner", at: "2026-12-10T09:00:00Z" } });
  app.promises.seed([prom("prm-1", "cust-p", "ord-32", 300, "2026-12-20"), prom("prm-2", "cust-a", "ord-33", 400, "2026-12-15")]);
  return app;
}

const owner = (app, text, sessionId) => think(app, { role: "owner", shopId: "shop-in", text, sessionId, epoch: "2026-12-20" });
const customer = (app, text, sessionId) => think(app, { role: "customer", customerId: "cust-r", text, sessionId, epoch: "2026-12-20" });

test("begin, emit, end, get and list: ids, order, reply, newest first", () => {
  const ts = createTraceStore({ now: clock });
  const a = ts.begin({ slot: "owner", actor: "Sharma Store owner", shopId: "shop-in", input: "briefing" });
  assert.equal(a, "tr-1");
  ts.emit("intent", "parse:briefing", { lang: "hi", planned: "briefing" }, {});
  ts.emit("tool", "briefing", { args: {}, outcome: "Aaj due: 1" }, {});
  const done = ts.end(a, "Aaj due: 1");
  assert.equal(done.reply, "Aaj due: 1");
  assert.equal(done.at, "2026-12-20T04:00:00.000Z");
  assert.deepEqual(done.events.map((e) => [e.seq, e.type, e.label]), [[1, "intent", "parse:briefing"], [2, "tool", "briefing"]]);

  const b = ts.begin({ slot: "customer", actor: "Rahul Sharma", shopId: "shop-in", input: "main kal 500 bhej dunga" });
  assert.equal(b, "tr-2");
  ts.emit("guard", "request_refund", { decision: "queued" }, { orderId: "ord-34", inboxId: "inb-1", secret: "not a ref" });
  assert.deepEqual(ts.get(b).events[0].refs, { orderId: "ord-34", inboxId: "inb-1" });
  assert.equal(ts.get("tr-9"), undefined);
  assert.deepEqual(ts.list().map((t) => t.id), ["tr-2", "tr-1"]);
  assert.deepEqual(ts.list({ limit: 1 }).map((t) => t.id), ["tr-2"]);
  assert.deepEqual(ts.list({ shopId: "shop-other" }), []);
  assert.deepEqual(ts.list({ shopId: "shop-in" }).length, 2);
});

test("begin while a trace is open closes the old one first", () => {
  const ts = createTraceStore({ now: clock });
  const a = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "x" });
  const b = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "y" });
  ts.emit("note", "after b began");
  assert.equal(ts.get(a).reply, null);
  assert.equal(ts.get(a).events.length, 0);
  assert.equal(ts.get(b).events.length, 1);
});

test("emit with no open trace is dropped", () => {
  const ts = createTraceStore({ now: clock });
  assert.doesNotThrow(() => ts.emit("tool", "lookup_order", { args: {} }, {}));
  assert.deepEqual(ts.list(), []);
  const id = ts.begin({ slot: "system", actor: "system", shopId: "s", input: null });
  assert.equal(ts.get(id).events.length, 0);
});

test("emit never throws on garbage and drops what it cannot copy", () => {
  const ts = createTraceStore({ now: clock });
  const id = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "x" });
  const circular = {};
  circular.self = circular;
  assert.doesNotThrow(() => {
    ts.emit();
    ts.emit(null, null, null, null);
    ts.emit("bogus", 1, 2, 3);
    ts.emit("tool", Symbol("s"), circular, circular);
    ts.emit("tool", "t", "string detail", 42);
    ts.emit("guard", { toString() { throw new Error("no"); } }, undefined, { orderId: { nested: true } });
    ts.begin();
    ts.end(undefined, undefined);
    ts.list({ limit: -4 });
  });
  assert.ok(Array.isArray(ts.get(id).events));
});

test("detail is copied and truncated, so the trace cannot alias live objects", () => {
  const ts = createTraceStore({ now: clock });
  const id = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "x" });
  const args = { orderId: "ord-34", note: "n".repeat(500) };
  ts.emit("tool", "request_refund", { args, outcome: "o".repeat(500) }, {});
  args.orderId = "ord-99";
  const ev = ts.get(id).events[0];
  assert.equal(ev.detail.args.orderId, "ord-34");
  assert.equal(ev.detail.args.note.length, 200);
  assert.equal(ev.detail.outcome.length, 200);
});

test("attach sets app.trace with emit", () => {
  const ts = createTraceStore({ now: clock });
  const app = {};
  ts.attach(app);
  assert.equal(typeof app.trace.emit, "function");
  const id = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "x" });
  app.trace.emit("note", "hello");
  assert.equal(ts.get(id).events[0].label, "hello");
});

test("behaviour: the same messages with and without a trace give identical replies, inbox and ledger", async () => {
  const SEQ = [
    ["owner", "briefing"],
    ["customer", "main kal 500 bhej dunga"],
    ["customer", "haan"],
    ["owner", "proof Rahul"],
    ["owner", "Amit ko yaad dila do"],
    ["owner", "Priya ne 300 bheje"],
    ["owner", "Priya ka kitna baaki hai"],
    ["owner", "refund ord-34 5000 demo-big-1"],
    ["owner", "refund ord-34 100 dup-key-1"],
    ["owner", "refund ord-34 100 dup-key-1"]
  ];
  async function play(traced) {
    const app = world();
    const ts = createTraceStore({ now: clock });
    if (traced) ts.attach(app);
    const replies = [];
    for (const [i, [who, text]] of SEQ.entries()) {
      const id = traced ? ts.begin({ slot: who, actor: who, shopId: "shop-in", input: text }) : undefined;
      const reply = who === "owner" ? await owner(app, text, `s-${i}`) : await customer(app, text, `s-${i}`);
      replies.push(reply);
      if (traced) ts.end(id, reply);
    }
    // Decide every pending item the same way in both runs.
    for (const item of app.inbox.list("pending")) replies.push(JSON.stringify(await app.approve(item.id)));
    const inbox = app.inbox.list();
    return { replies, inbox, ledger: app.paymentsView(), sent: app.channel.sent(), traces: traced ? ts.list() : [] };
  }
  const bare = await play(false);
  const traced = await play(true);
  assert.deepEqual(traced.replies, bare.replies);
  assert.deepEqual(traced.inbox, bare.inbox);
  assert.deepEqual(traced.ledger, bare.ledger);
  assert.deepEqual(traced.sent, bare.sent);
  assert.equal(traced.traces.length, SEQ.length);
  assert.ok(traced.traces.every((t) => t.events.length > 0));
});

test("a refused over-total refund: the guard event reason equals the inbox item reason", async () => {
  const app = world();
  const ts = createTraceStore({ now: clock });
  ts.attach(app);
  const id = ts.begin({ slot: "owner", actor: "Sharma Store owner", shopId: "shop-in", input: "refund ord-34 5000 demo-big-1" });
  const reply = await owner(app, "refund ord-34 5000 demo-big-1", "refund-1");
  ts.end(id, reply);
  const item = app.inbox.list("refused").at(-1);
  const trace = ts.get(id);
  const guard = trace.events.find((e) => e.type === "guard" && e.label === "request_refund");
  assert.ok(guard, "guard event present");
  assert.equal(guard.detail.decision, "refused");
  assert.equal(guard.detail.reason, item.reason);
  assert.equal(guard.refs.inboxId, item.id);
  assert.equal(guard.refs.orderId, "ord-34");
  assert.equal(guard.refs.customerId, "cust-r");
  assert.equal(reply, `Refused: ${item.reason}`);
});

test("a trace shows the intent and the tool names the turn called", async () => {
  const app = world();
  const ts = createTraceStore({ now: clock });
  ts.attach(app);

  const refund = ts.begin({ slot: "owner", actor: "owner", shopId: "shop-in", input: "refund ord-34 100 dup-key-1" });
  await owner(app, "refund ord-34 100 dup-key-1", "t-1");
  const r = ts.get(refund);
  assert.equal(r.events[0].type, "intent");
  assert.equal(r.events[0].label, "owner_command:refund");
  assert.equal(r.events[0].detail.planned, "request_refund");
  assert.ok(r.events.some((e) => e.type === "tool" && e.label === "request_refund" && e.detail.args.orderId === "ord-34"));

  const proof = ts.begin({ slot: "owner", actor: "owner", shopId: "shop-in", input: "proof Rahul" });
  await owner(app, "proof Rahul", "t-2");
  const p = ts.get(proof);
  assert.ok(p.events.some((e) => e.type === "tool" && e.label === "show_proof"));
  assert.ok(p.events.some((e) => e.type === "record" && e.label === "show_proof"));
});

test("causal order: for a refund request the tool event opens before the guard event it triggers", async () => {
  const app = world();
  const ts = createTraceStore({ now: clock });
  ts.attach(app);
  const id = ts.begin({ slot: "owner", actor: "Sharma Store owner", shopId: "shop-in", input: "refund ord-34 100 order-key-1" });
  const reply = await owner(app, "refund ord-34 100 order-key-1", "order-1");
  ts.end(id, reply);
  const ev = ts.get(id).events;
  const seqOf = (type, label) => ev.find((e) => e.type === type && e.label === label)?.seq;
  const intent = seqOf("intent", "owner_command:refund");
  const tool = seqOf("tool", "request_refund");
  const guard = seqOf("guard", "request_refund");
  assert.ok(intent && tool && guard, "all three events present");
  assert.ok(intent < tool && tool < guard, `order ${intent} < ${tool} < ${guard}`);
  const call = ev.find((e) => e.type === "tool" && e.label === "request_refund");
  assert.match(call.detail.outcome, /"status"/);
});

test("a tool that throws: the tool event keeps its place and records the error, and the error still propagates", async () => {
  const ts = createTraceStore({ now: clock });
  const app = {};
  ts.attach(app);
  const [wrapped] = traceTools(app, [{ name: "lookup_order", execute: () => { throw new Error("boom"); } }]);
  const id = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "x" });
  assert.throws(() => wrapped.execute({ orderId: "ord-1" }), /boom/);
  const [ev] = ts.get(id).events;
  assert.equal(ev.type, "tool");
  assert.equal(ev.detail.outcome, "threw: boom");
});

test("redact is applied to every stored string, and customerId is kept as given", () => {
  const redact = (s) => s.replace(/\d{12}/g, "[masked]");
  const ts = createTraceStore({ now: clock, redact });
  const id = ts.begin({ slot: "customer", actor: "Rahul 919800000101", shopId: "shop-in", input: "my no 919800000101", customerId: "cust-r" });
  ts.emit("note", "label 919800000101", { plain: "919800000101", nested: { p: "919800000101" }, n: 5 }, {});
  ts.end(id, "reply 919800000101");
  const t = ts.get(id);
  assert.doesNotMatch(JSON.stringify(t), /\d{12}/);
  assert.equal(t.input, "my no [masked]");
  assert.equal(t.reply, "reply [masked]");
  assert.equal(t.actor, "Rahul [masked]");
  assert.equal(t.customerId, "cust-r");
  assert.equal(t.events[0].label, "label [masked]");
  assert.equal(t.events[0].detail.plain, "[masked]");
  assert.equal(t.events[0].detail.nested.p, "[masked]");
  assert.equal(t.events[0].detail.n, 5);
});

test("purgeCustomer deletes the customer's traces (by begin or by event ref) and keeps the rest", () => {
  const ts = createTraceStore({ now: clock });
  const a = ts.begin({ slot: "customer", actor: "Rahul", shopId: "shop-in", input: "hi", customerId: "cust-r" });
  ts.emit("note", "x");
  const b = ts.begin({ slot: "owner", actor: "owner", shopId: "shop-in", input: "refund" });
  ts.emit("guard", "request_refund", { decision: "queued" }, { customerId: "cust-r", orderId: "ord-34" });
  const c = ts.begin({ slot: "customer", actor: "Amit", shopId: "shop-in", input: "hi", customerId: "cust-a" });
  ts.emit("note", "y");
  assert.equal(ts.purgeCustomer("cust-r"), 2);
  assert.equal(ts.get(a), undefined);
  assert.equal(ts.get(b), undefined);
  assert.ok(ts.get(c));
  assert.deepEqual(ts.list().map((t) => t.id), [c]);
  assert.equal(ts.purgeCustomer("cust-r"), 0);
  assert.equal(ts.purgeCustomer(""), 0);
  assert.equal(ts.purgeCustomer(undefined), 0);
});

test("clear empties the store and keeps the id counter", () => {
  const ts = createTraceStore({ now: clock });
  ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "a" });
  ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "b" });
  ts.clear();
  assert.deepEqual(ts.list(), []);
  assert.equal(ts.get("tr-1"), undefined);
  ts.emit("note", "dropped: no open trace after clear");
  const next = ts.begin({ slot: "owner", actor: "o", shopId: "s", input: "c" });
  assert.equal(next, "tr-3");
});
