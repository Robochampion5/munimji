// Seeded stateful property test: random owner and customer commands, approve/reject, shop switches and clock moves
// against the real sim. After every step the money and approval invariants must hold.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSim } from "../src/ui/sim.mjs";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 7301;
const STEPS = 400;
const KEYS = ["k-a", "k-b", "k-c", "dup-1", "dup-1", "dup-2", "pay-9", "rf-3"];
const ORDERS = ["ord-31", "ord-32", "ord-33", "ord-34", "ord-1", "ord-5"]; // Sharma orders plus two other-shop orders
const NAMES = ["Rahul", "Priya", "Amit", "Amara", "Ben"];

test(`stateful: ${STEPS} random steps keep refund, collection, key and approval invariants`, async () => {
  const rng = mulberry32(SEED);
  const pick = (xs) => xs[Math.floor(rng() * xs.length)];
  const sim = createSim({ rateLimit: null });
  const app = sim._world().app;
  let session = "shop-in"; // shop of the owner phone, as the test drives it
  const decidedBy = new Map(); // inbox id -> shop that approved it (the session shop at decide time)
  const log = [];
  const violations = [];

  const ownerText = () => {
    const r = rng();
    const amt = pick(["50", "100", "250", "800", "1200", "5000", "-20", "0", "99999999999999999999"]);
    if (r < 0.3) return `refund ${pick(ORDERS)} ${amt} ${pick(KEYS)}`;
    if (r < 0.5) return `charge ${pick(ORDERS)} ${amt} ${pick(KEYS)}`;
    if (r < 0.8) return `${pick(NAMES)} ne ${amt} bheje ${pick(ORDERS)}`;
    return `${pick(NAMES)} ka kitna baaki hai`;
  };
  const customerText = () => pick(["main kal 500 bhej dunga", "haan", "mera balance", `refund ${pick(ORDERS)} 100 ${pick(KEYS)}`, "Priya ne 300 bheje"]);

  function check(step) {
    const view = app.paymentsView();
    for (const o of app.data().orders) {
      const mine = view.filter((e) => e.orderId === o.id);
      const refunded = mine.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amountMinor, 0);
      const collected = mine.filter((e) => e.kind !== "refund").reduce((s, e) => s + e.amountMinor, 0);
      const totalMinor = Math.round(o.totalUsd * 100);
      if (refunded > collected) violations.push(`${step}: ${o.id} refunded ${refunded} > collected ${collected}`);
      if (collected > totalMinor) violations.push(`${step}: ${o.id} collected ${collected} > total ${totalMinor}`);
    }
    const ledger = app.payments.ledger.all();
    const perKey = new Map();
    for (const e of ledger) perKey.set(`${e.kind}:${e.key}`, (perKey.get(`${e.kind}:${e.key}`) ?? 0) + 1);
    for (const [k, n] of perKey) if (n > 1) violations.push(`${step}: ${k} executed ${n} times`);
    for (const i of app.inbox.list("executed")) {
      const owner = decidedBy.get(i.id);
      if (owner === undefined) violations.push(`${step}: ${i.id} ${i.kind} executed without an approval recorded by the test; ${JSON.stringify(i.payload)} result ${JSON.stringify(i.result)}`);
      else if (owner !== app.shopOfItem(i)) violations.push(`${step}: ${i.id} approved by ${owner} but belongs to ${app.shopOfItem(i)}`);
    }
  }

  for (let step = 0; step < STEPS; step++) {
    const r = rng();
    let what;
    try {
      if (r < 0.3) {
        what = "owner-msg";
        await sim.setShop(session);
        await sim.send("owner", ownerText());
      } else if (r < 0.4) {
        what = "customer-msg";
        await sim.setCustomer(pick(["cust-r", "cust-p", "cust-a"]));
        await sim.send("customer", customerText());
      } else if (r < 0.7) {
        what = "decide";
        const { items } = await sim.inbox("open");
        const pending = items.filter((i) => i.status === "pending" || i.status === "held");
        if (pending.length) {
          const item = pick(pending);
          const action = rng() < 0.7 ? "approve" : "reject";
          await sim.setShop(session);
          // Mirror the decision: approve by the session shop only if the item belongs to it (otherwise the sim refuses).
          if (action === "approve") {
            const mine = app.shopOfItem(app.inbox.get(item.id)) === session;
            try {
              await sim.decide(item.id, action);
              if (mine) decidedBy.set(item.id, session);
            } catch (e) {
              if (mine) throw e;
            }
          } else {
            await sim.decide(item.id, action).catch(() => {});
          }
        }
      } else if (r < 0.8) {
        what = "switch-shop";
        session = pick(["shop-in", "shop-1", "shop-2"]);
        await sim.setShop(session);
      } else {
        what = "clock";
        const change = pick([{ add: "1h" }, { add: "1d" }, { set: "2026-12-21T09:05" }, { set: "2026-12-20T21:30" }]);
        await sim.setClock(change);
      }
    } catch (e) {
      // Refusals are normal (409 already decided, 404 other shop). Anything else is a crash.
      if (!(e && typeof e.status === "number" && e.status < 500)) violations.push(`step ${step} (${what}) crashed: ${e?.message}`);
    }
    log.push(what);
    check(`step ${step} (${what})`);
    if (violations.length > 10) break;
  }

  assert.deepEqual(violations.slice(0, 10), []);
  const kinds = new Set(log);
  assert.ok(kinds.size >= 5, `exercised ${[...kinds].join(", ")}`);
  assert.ok(STEPS >= 300);
});

test("stateful: the refund guard alone never lets refunds exceed collection (seeded, owner refunds only)", async () => {
  const rng = mulberry32(SEED + 1);
  const sim = createSim({ rateLimit: null });
  const app = sim._world().app;
  await sim.setShop("shop-in");
  for (let i = 0; i < 120; i++) {
    const amt = 1 + Math.floor(rng() * 1500);
    await sim.send("owner", `refund ord-34 ${amt} rf-${i}`).catch(() => {});
    const { items } = await sim.inbox("pending");
    for (const it of items.filter((x) => x.kind === "refund")) await sim.decide(it.id, rng() < 0.5 ? "approve" : "reject").catch(() => {});
    const refunded = app.payments.ledger.all().filter((e) => e.kind === "refund" && e.orderId === "ord-34").reduce((s, e) => s + e.amountUsd, 0);
    assert.ok(refunded <= 600, `refunded ${refunded} of 600`);
  }
});

test("stateful: a charge cannot take an order past its total after a received payment", { todo: "F-01 checkPayment ignores receipts for charges; a 500 receipt then an 800 charge on an 800 order both execute" }, async () => {
  const sim = createSim({ rateLimit: null });
  const app = sim._world().app;
  await sim.setShop("shop-in");
  await sim.send("owner", "Priya ne 500 bheje ord-32");
  for (const it of (await sim.inbox("pending")).items) await sim.decide(it.id, "approve");
  await sim.send("owner", "charge ord-32 800 f01-key");
  for (const it of (await sim.inbox("pending")).items) await sim.decide(it.id, "approve");
  const collected = app.paymentsView().filter((e) => e.orderId === "ord-32" && e.kind !== "refund").reduce((s, e) => s + e.amountMinor, 0);
  assert.ok(collected <= 80000, `collected ${collected} on an order of 80000`);
});
