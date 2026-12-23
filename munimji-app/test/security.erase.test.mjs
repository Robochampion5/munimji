// Item 9: customer erasure removes personal data and message text, keeps money rows, and the CLI enforces the shop.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { think } from "../src/brain.mjs";
import { createSim } from "../src/ui/sim.mjs";

const PHONE = "919800000101";
const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));

let tracesRightAfterErase, sim, world, before_, erasedReply, selfReply, ownerReply, challenge, rawSent, outboxAfterErase;

// The state right before erasure, to compare money rows afterwards.
const moneyOf = (w) => ({
  orders: w.app.data().orders.filter((o) => o.customerId === "cust-r").map((o) => [o.id, o.totalUsd, o.status]),
  payments: w.app.paymentsView().filter((p) => p.orderId === "ord-31" || p.orderId === "ord-34").map((p) => [p.orderId, p.kind, p.amountMinor]),
  promises: w.app.promises.all().filter((p) => p.customerId === "cust-r").map((p) => [p.id, p.amountUsd, p.status, p.promisedBy]),
});

before(async () => {
  sim = createSim({ rateLimit: null });
  await sim.setShop("shop-in");
  await sim.setCustomer("cust-r");
  await sim.send("customer", "main kal 500 bhej dunga");
  await sim.send("customer", "haan");
  await sim.send("customer", "I prefer UPI on Sundays");
  await sim.send("owner", "proof Rahul");
  await sim.setClock({ set: "2026-12-23T10:00" });
  await sim.send("owner", "Rahul ne 200 bheje");
  await sim.send("owner", "Rahul ko follow up bhejo");
  const pending = (await sim.inbox("all")).items;
  const receipt = pending.find((i) => i.kind === "payment_record");
  const followup = pending.find((i) => i.kind === "followup");
  await sim.decide(receipt.id, "approve");
  await sim.decide(followup.id, "approve");
  world = sim._world();
  before_ = { khata: (await sim.khata()).total, memory: (await world.app.memory.recall("cust-r")).length, money: moneyOf(world) };
  assert.ok(before_.memory > 0, "customer has a memory record before erasure");
  rawSent = world.app.channel.sent().filter((m) => m.to === PHONE).length;
  assert.ok(rawSent > 0, "messages to the customer's phone exist before erasure");

  const r = await sim.erase("cust-r");
  assert.equal(r.erased, true);
  tracesRightAfterErase = JSON.stringify(await sim.traces()); // before the probes below, which are new turns
  // Replies are recorded after erasure, for the assertions below.
  ownerReply = (await sim.send("owner", "proof Rahul")).messages.at(-1).text;
  erasedReply = ownerReply;
  selfReply = await think(world.app, { role: "customer", customerId: "cust-r", text: "my balance", sessionId: "erase-test" });
  // Captured before the pairing challenge below, which is the one message the bot is allowed to send him.
  outboxAfterErase = world.app.channel.sent().filter((m) => m.to === PHONE).length;
  challenge = await world.gw.receive(PHONE, "proof");
});
after(() => sim?.reset());

test("the chat transcript for the customer is empty", async () => {
  assert.equal((await sim.chat("customer")).messages.length, 0);
});

test("no trace refers to the customer id or his phone", async () => {
  const hay = JSON.stringify(await sim.traces());
  assert.ok(!hay.includes(PHONE), "phone in traces");
  assert.ok(!hay.includes("cust-r"), "customer id in traces");
});

// F-15: the owner's own turns ("proof Rahul", "Rahul ne 200 bheje") keep his name in trace input and reply.
test("no trace holds his name", async () => {
  const hay = tracesRightAfterErase;
  assert.ok(!hay.includes("Rahul"), `name in traces: ${hay.match(/.{0,60}Rahul.{0,20}/)?.[0]}`);
});

test("outbox has no message to his phone (before the pairing challenge)", () => {
  assert.equal(outboxAfterErase, 0);
});

test("promise and receipt sources are gone; amounts and statuses are kept", () => {
  const mine = world.app.promises.all().filter((p) => p.customerId === "cust-r");
  assert.ok(mine.length > 0);
  for (const p of mine) {
    assert.ok(p.source == null, "no source text");
    assert.ok(!JSON.stringify(p).includes("main kal 500"));
  }
  assert.deepEqual(mine.map((p) => [p.id, p.amountUsd, p.status, p.promisedBy]), before_.money.promises);
  for (const r of world.app.receipts.all().filter((r) => r.customerId === "cust-r")) assert.ok(r.source == null);
});

test("inbox payloads of the customer have no text or source", () => {
  const items = world.app.inbox.list().filter((i) => i.payload?.customerId === "cust-r");
  assert.ok(items.length > 0);
  for (const i of items) {
    assert.equal(i.payload.text ?? null, null);
    assert.equal(i.payload.source ?? null, null);
  }
});

test("customer record is anonymised", () => {
  const c = world.app.customer("cust-r");
  assert.ok(c, "record kept (orders point at it)");
  assert.match(c.name, /^Erased/);
  assert.equal(c.phone, "erased");
});

test("the phone no longer resolves to his identity", () => {
  assert.equal(world.gw.identity.resolve("mock", PHONE), undefined);
});

test("memory for the customer is empty", async () => {
  assert.deepEqual(await world.app.memory.recall("cust-r"), []);
});

test("orders, totals, ledger rows and promise amounts are kept", () => {
  assert.deepEqual(moneyOf(world), before_.money);
  assert.equal(world.app.order("ord-31").totalUsd, 1200);
  assert.equal(world.app.order("ord-34").totalUsd, 600);
});

test("khata has no row named Rahul, but the open total is unchanged", async () => {
  const k = await sim.khata();
  assert.ok(!k.customers.some((c) => /Rahul/.test(c.name)));
  assert.equal(k.total, before_.khata);
});

test("owner asking about him gets a reply with no quoted promise text", () => {
  assert.ok(!/main kal 500/.test(ownerReply), `reply: ${ownerReply}`);
  console.log(`owner "proof Rahul" after erasure: ${erasedReply}`);
});

test("a message from his old phone gets the pairing challenge, not his data", () => {
  assert.match(challenge.reply ?? "", /pairing code/);
  assert.ok(!/main kal 500|Rahul|200/.test(challenge.reply ?? ""));
});

test("self-service brain for the customer returns nothing personal", () => {
  assert.ok(!/main kal 500|Rahul|919800000101/.test(selfReply), `self: ${selfReply}`);
  console.log(`self-service after erasure: ${selfReply}`);
});

test("erasing a customer of another shop is refused and changes nothing", async () => {
  const before = JSON.stringify(world.app.customer("cust-1"));
  await assert.rejects(() => sim.erase("cust-1"), (e) => e.status === 404);
  assert.equal(JSON.stringify(world.app.customer("cust-1")), before);
});

test("the proof file holds counts only, no message text", () => {
  const dir = join(world.app.dir, "erasure");
  assert.ok(existsSync(dir));
  const files = readdirSync(dir).filter((f) => f.startsWith("cust-r-"));
  assert.ok(files.length >= 1);
  const text = readFileSync(join(dir, files[0]), "utf8");
  assert.ok(!/main kal 500|Rahul|Sunday/.test(text));
  assert.match(text, /recordsErased/);
});

test("CLI: erase works for a shop-1 customer, fails for another shop and without --shop", () => {
  const dir = mkdtempSync(join(tmpdir(), "munimji-sec-cli-"));
  const env = { ...process.env, MUNIMJI_STATE: dir, FI_API_KEY: "", FI_SECRET_KEY: "", TRAJECTDB_URL: "" }; // never trace from a test, even with keys in .env
  try {
    const seed = spawnSync(process.execPath, [CLI, "seed"], { env, cwd: APP_ROOT, encoding: "utf8" });
    assert.equal(seed.status, 0, seed.stderr);

    const wrongShop = spawnSync(process.execPath, [CLI, "erase", "cust-1", "--shop", "shop-2"], { env, cwd: APP_ROOT, encoding: "utf8" });
    assert.equal(wrongShop.status, 1);
    assert.match(wrongShop.stderr, /no customer matches/);

    const noShop = spawnSync(process.execPath, [CLI, "erase", "cust-1"], { env, cwd: APP_ROOT, encoding: "utf8" });
    assert.equal(noShop.status, 1);

    const ok = spawnSync(process.execPath, [CLI, "erase", "cust-1", "--shop", "shop-1"], { env, cwd: APP_ROOT, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /erased/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
