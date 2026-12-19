// Phase 7: the real sim behind the real HTTP server. Identity, cross-shop blocking, virtual clock and quiet hours,
// escaping, the autoplay beats replayed end to end, and the money guard staying unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createSim } from "../src/ui/sim.mjs";
import { createUiServer } from "../src/ui/server.mjs";
import { BEATS, TOUR_BEATS } from "../src/ui/demo-script.mjs";

let server, base, sim;
before(async () => {
  sim = createSim();
  server = createUiServer(sim);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json(), type: r.headers.get("content-type") }; };
const post = async (p, body = {}) => { const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "x-munimji-token": server.token }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const fresh = async () => { await post("/api/reset"); };
const lastOut = (messages) => [...messages].reverse().find((m) => m.dir === "out")?.text;

test("state: fresh world, sandbox flags, session defaults, no real clock", async () => {
  await fresh();
  const { body } = await get("/api/state");
  assert.equal(body.session.shopId, "shop-in");
  assert.equal(body.clock.iso, "2026-12-20T04:00:00.000Z");
  assert.equal(body.clock.tz, "Asia/Kolkata");
  assert.equal(body.about.whatsapp, false);
  assert.ok(body.shops.some((s) => s.id === "shop-1") && body.customers.some((c) => c.id === "cust-r"));
});

test("cross-shop: list, approve and reject are blocked at the API, even when the body claims another shop", async () => {
  await fresh();
  await post("/api/session/shop", { shopId: "shop-1" });
  const queued = await post("/api/chat/owner", { text: "refund ord-2 10 k-cross-1" });
  assert.match(lastOut(queued.body.messages), /Queued as/);
  const id = (await get("/api/inbox")).body.items[0].id;
  assert.ok(id);

  await post("/api/session/shop", { shopId: "shop-in" });
  assert.deepEqual((await get("/api/inbox?status=all")).body.items.filter((i) => i.id === id), []); // not listed
  for (const action of ["approve", "reject"]) {
    const r = await post(`/api/inbox/${id}/${action}`, { shopId: "shop-1", role: "owner", phone: "15550000001" }); // claims are ignored
    assert.equal(r.status, 404, action);
    assert.match(r.body.error, /No inbox item/);
  }
  assert.equal(sim._world().app.inbox.get(id).status, "pending"); // untouched
  assert.equal(sim._world().app.payments.ledger.all().length, 0); // no money moved

  await post("/api/session/shop", { shopId: "shop-1" }); // the rightful owner can still act
  assert.equal((await post(`/api/inbox/${id}/approve`)).body.item.status, "executed");
});

test("cross-shop: the Sharma owner phone cannot refund another shop's order", async () => {
  await fresh();
  const r = await post("/api/chat/owner", { text: "refund ord-2 10 k-x-2" });
  assert.match(lastOut(r.body.messages), /belongs to another shop/);
});

test("a customer cannot see another shop's traces or the owner's items", async () => {
  await fresh();
  await post("/api/session/customer", { customerId: "cust-1" }); // a shop-1 customer
  const t = await post("/api/chat/customer", { text: "mera balance" });
  assert.equal((await get(`/api/trace/${t.body.traceId}`)).status, 200); // own trace
  await post("/api/session/customer", { customerId: "cust-r" });
  assert.equal((await get(`/api/trace/${t.body.traceId}`)).status, 404); // someone else's
  assert.equal((await get("/api/inbox?status=all")).body.items.every((i) => !/shop-1/.test(i.id)), true);
});

test("HTML-looking text round-trips as data (JSON), never as markup", async () => {
  await fresh();
  const evil = `<img src=x onerror="alert(1)"> <script>alert(2)</script>`;
  const r = await post("/api/chat/customer", { text: evil });
  assert.equal(r.body.messages[0].text, evil);
  const again = await get("/api/chat/customer");
  assert.match(again.type, /application\/json/);
  assert.equal(again.body.messages[0].text, evil);
});

test("the page code never builds HTML from text", () => {
  const js = readFileSync(new URL("../public/ui/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/ui/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=|https?:\/\//i);
  assert.doesNotMatch(html.replace(/<script[^>]*src="[^"]*"[^>]*>\s*<\/script>/g, ""), /<script/i);
});

test("virtual clock: moves only the sim clock, quiet hours hold a follow-up and the next morning releases it", async () => {
  await fresh();
  const realBefore = Date.now();
  await post("/api/chat/owner", { text: "Amit ko yaad dila do" });
  const item = (await get("/api/inbox")).body.items.find((i) => i.kind === "followup");
  assert.ok(item?.draftText);

  const night = await post("/api/clock", { set: "2026-12-20T21:30" }); // 21:30 shop time
  assert.equal(night.body.clock.quietHours, true);
  assert.equal(night.body.clock.iso, "2026-12-20T16:00:00.000Z");
  const held = await post(`/api/inbox/${item.id}/approve`);
  assert.equal(held.body.item.status, "held");
  assert.ok(held.body.item.sendAfter);
  assert.equal(held.body.messages.length, 0); // nothing delivered yet
  await post("/api/session/customer", { customerId: "cust-a" });
  assert.equal((await get("/api/chat/customer")).body.messages.length, 0);

  const morning = await post("/api/clock", { set: "2026-12-21T09:05" });
  assert.equal(morning.body.clock.quietHours, false);
  assert.equal(morning.body.released.length, 1);
  assert.match(morning.body.released[0].text, /Amit/);
  const inCustomerChat = (await get("/api/chat/customer")).body.messages;
  assert.equal(inCustomerChat.length, 1);
  assert.equal(inCustomerChat[0].kind, "delivered");
  assert.equal(sim._world().app.inbox.get(item.id).status, "executed");

  assert.ok(Math.abs(Date.now() - realBefore) < 20000, "the system clock is untouched");
  assert.equal((await post("/api/clock", { add: "1h" })).body.clock.iso, "2026-12-21T04:35:00.000Z");
  assert.equal((await post("/api/clock", { add: "x" })).status, 400);
  assert.equal((await post("/api/clock", { set: "not a date" })).status, 400);
});

test("every autoplay beat replays against the real sim, in order, from a fresh reset", async () => {
  await fresh();
  const seen = [];
  for (const beat of BEATS) {
    for (const step of beat.steps) {
      if (step.do === "say") {
        const r = await post(`/api/chat/${step.actor}`, { text: step.text });
        assert.equal(r.status, 200, `${beat.id}: ${step.text}`);
        const reply = lastOut(r.body.messages) ?? "";
        if (step.expect) assert.match(reply, new RegExp(step.expect), `${beat.id}: "${step.text}" -> ${reply}`);
        seen.push(reply);
      } else if (step.do === "customer") await post("/api/session/customer", { customerId: step.customerId });
      else if (step.do === "approve") {
        const item = (await get("/api/inbox")).body.items.find((i) => i.kind === step.kind);
        assert.ok(item, `${beat.id}: no pending ${step.kind} to approve`);
        const r = await post(`/api/inbox/${item.id}/approve`);
        assert.equal(r.body.item.status, "executed", `${beat.id}: ${step.kind}`);
      } else if (step.do === "briefing") {
        const r = await post("/api/briefing");
        assert.match(r.body.message.text, /Aaj due/);
      } else if (step.do === "crash") {
        const r = await post("/api/crash");
        assert.equal(r.body.killedBy, "SIGKILL");
        assert.equal(r.body.bankCharges, 1);
      }
    }
  }
  assert.ok(seen.length >= 8);
  const w = sim._world();
  assert.equal(w.app.payments.ledger.all().filter((e) => e.kind === "charge").length, 1); // exactly one sandbox charge
  assert.equal(w.app.payments.ledger.all().filter((e) => e.kind === "refund").length, 0); // no refund ever moved
});

test("khata and trace after the reconciliation: balances in ₹, trace shows tools and guard reasons", async () => {
  await fresh();
  const asked = await post("/api/chat/owner", { text: "refund ord-34 5000 demo-big-1" });
  assert.match(lastOut(asked.body.messages), /Refused: .*₹5000.*₹600/);
  const tr = (await get(`/api/trace/${asked.body.traceId}`)).body;
  assert.equal(tr.input, "refund ord-34 5000 demo-big-1");
  assert.ok(tr.events.some((e) => e.type === "intent"));
  assert.ok(tr.events.some((e) => e.type === "guard" && e.detail.decision === "refused" && /order total/.test(e.detail.reason)));
  const k = (await get("/api/khata")).body;
  assert.equal(k.currency, "INR");
  assert.match(k.customers.find((c) => c.id === "cust-r").open, /^₹/);
  assert.ok((await get("/api/trace")).body.traces.length >= 1);
});

test("evals read the latest result files: main 85/85, held-out 16/17 with the one bad case", async () => {
  const { status, body } = await get("/api/evals");
  assert.equal(status, 200);
  assert.equal(body.main.passed, 85);
  assert.equal(body.main.total, 85);
  assert.equal(body.heldout.passed, 16);
  assert.equal(body.heldout.total, 17);
  assert.deepEqual(body.failing.map((f) => f.id), ["ho-14"]);
  assert.equal(body.moneyMoved, false);
});

test("run log is computed live: 14 steps, all PASS", async () => {
  const { body } = await get("/api/runlog");
  assert.equal(body.total, 14);
  assert.equal(body.passed, 14);
  assert.ok(body.steps.every((s) => s.ok && s.detail));
});

test("briefing reaches the owner chat; reject works; a rejected item cannot be approved afterwards", async () => {
  await fresh();
  const b = await post("/api/briefing");
  assert.equal(b.body.message.kind, "briefing");
  assert.equal((await get("/api/chat/owner")).body.messages.at(-1).text, b.body.message.text);
  await post("/api/chat/owner", { text: "refund ord-34 100 k-rej-1" });
  const id = (await get("/api/inbox")).body.items[0].id;
  assert.equal((await post(`/api/inbox/${id}/reject`)).body.item.status, "denied");
  assert.equal((await post(`/api/inbox/${id}/approve`)).status, 409);
});

test("the full tour replays against the real sim: expectations hold, quiet hours hold then release, the payment record stays pending, no charge", async () => {
  await fresh();
  for (const beat of TOUR_BEATS) {
    for (const step of beat.steps) {
      if (step.do === "say") {
        const r = await post(`/api/chat/${step.actor}`, { text: step.text });
        if (step.expect) assert.match(lastOut(r.body.messages) ?? "", new RegExp(step.expect), `${beat.id}: "${step.text}"`);
      } else if (step.do === "customer") await post("/api/session/customer", { customerId: step.customerId });
      else if (step.do === "clock") await post("/api/clock", { set: step.set });
      else if (step.do === "briefing") await post("/api/briefing");
      else if (step.do === "approve") {
        const item = (await get("/api/inbox")).body.items.filter((i) => i.kind === step.kind && i.status === "pending").pop();
        assert.ok(item, `${beat.id}: no pending ${step.kind}`);
        const r = await post(`/api/inbox/${item.id}/approve`);
        assert.equal(r.body.item.status, beat.id === "t-quiet" ? "held" : "executed", beat.id);
      }
    }
  }
  const items = (await get("/api/inbox?status=all")).body.items ?? [];
  assert.ok(items.some((i) => i.kind === "payment_record" && i.status === "pending"), "the reconciliation stays pending");
  const w = sim._world();
  assert.equal(w.app.payments.ledger.all().filter((e) => e.kind === "charge").length, 0);
});
