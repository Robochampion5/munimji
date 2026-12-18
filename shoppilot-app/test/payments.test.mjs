// Unit tests for the payment guard, saga and sandbox-only money rule (src/payments.mjs, src/crash-child.mjs).
// Every test uses its own temp dir. PAYMENTS_MODE is only ever passed as an env object, never set on process.env.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  checkPayment,
  createPaymentAdapter,
  createPayments,
  PaymentsLiveDisabled
} from "../src/payments.mjs";

const CRASH_CHILD = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "crash-child.mjs");
const dirs = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), "shoppilot-pay-"));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const order100 = () => ({ totalUsd: 100 });
const chargesIn = (adapter) => adapter.bank.all().filter((e) => e.op === "charge");

test("checkPayment: refund over the order total is refused", () => {
  const reason = checkPayment("refund", { order: { totalUsd: 100 }, amountUsd: 150 });
  assert.equal(typeof reason, "string");
  assert.match(reason, /exceeds the order total/);
});

test("checkPayment: refund of exactly the order total is allowed", () => {
  assert.equal(checkPayment("refund", { order: { totalUsd: 100 }, amountUsd: 100 }), null);
});

test("checkPayment: zero, negative and NaN amounts are refused", () => {
  for (const amountUsd of [0, -5, Number.NaN]) {
    const reason = checkPayment("refund", { order: { totalUsd: 100 }, amountUsd });
    assert.equal(typeof reason, "string", `amount ${amountUsd} should be refused`);
    assert.match(reason, /positive number/);
  }
});

test("checkPayment: cumulative refunds above the order total are refused", () => {
  const reason = checkPayment("refund", { order: { totalUsd: 100 }, amountUsd: 50, settledUsd: 60 });
  assert.equal(typeof reason, "string");
  assert.match(reason, /exceeds the order total/);
  assert.equal(checkPayment("refund", { order: { totalUsd: 100 }, amountUsd: 40, settledUsd: 60 }), null);
});

test("checkPayment: unknown order is refused", () => {
  assert.equal(checkPayment("charge", { order: undefined, amountUsd: 10 }), "order not found");
});

test("createPayments: refund over the order total is refused and writes nothing to the bank", async () => {
  const dir = tmp();
  const adapter = createPaymentAdapter({ dir, env: {} });
  const payments = createPayments({ dir, adapter, getOrder: order100 });
  const r = await payments.refund({ idempotencyKey: "r1", orderId: "o1", amountUsd: 150 });
  assert.equal(r.ok, false);
  assert.equal(r.status, "refused");
  assert.equal(adapter.bank.all().length, 0);
});

test("createPayments: a valid charge lands once; replays and key reuse are blocked", async () => {
  const dir = tmp();
  const adapter = createPaymentAdapter({ dir, env: {} });
  const payments = createPayments({ dir, adapter, getOrder: order100 });

  const first = await payments.charge({ idempotencyKey: "k1", orderId: "o1", amountUsd: 50 });
  assert.equal(first.ok, true);
  assert.equal(first.status, "charged");
  assert.equal(chargesIn(adapter).length, 1);

  const same = await payments.charge({ idempotencyKey: "k1", orderId: "o1", amountUsd: 50 });
  assert.equal(same.ok, false);
  assert.equal(same.status, "duplicate_blocked");
  assert.equal(chargesIn(adapter).length, 1);

  const different = await payments.charge({ idempotencyKey: "k1", orderId: "o1", amountUsd: 20 });
  assert.equal(different.ok, false);
  assert.equal(different.status, "duplicate_blocked");
  assert.match(different.reason, /different/);
  assert.equal(chargesIn(adapter).length, 1);
});

for (const point of ["afterBank", "afterLedger"]) {
  test(`crash at ${point}: resume completes the charge once and the replay is blocked`, async () => {
    const dir = tmp();
    const req = { idempotencyKey: "k", orderId: "o1", amountUsd: 50, orderTotalUsd: 100 };
    const child = spawnSync(process.execPath, [CRASH_CHILD, dir, "charge", point, JSON.stringify(req)]);
    assert.equal(child.signal, "SIGKILL");

    const adapter = createPaymentAdapter({ dir, env: {} });
    const payments = createPayments({ dir, adapter, getOrder: order100 });
    const in_flight = await payments.charge({ idempotencyKey: "k", orderId: "o1", amountUsd: 50 });
    assert.equal(in_flight.ok, false);
    assert.equal(in_flight.status, "in_flight");

    const resumed = await payments.charge(
      { idempotencyKey: "k", orderId: "o1", amountUsd: 50 },
      { staleAfterMs: 0 }
    );
    assert.equal(resumed.ok, true);
    assert.equal(resumed.status, "resumed");

    const next = await payments.charge({ idempotencyKey: "k", orderId: "o1", amountUsd: 50 });
    assert.equal(next.status, "duplicate_blocked");
    assert.equal(chargesIn(adapter).length, 1);
  });
}

test("no network call happens unless PAYMENTS_MODE=live, and live mode throws without any call", async () => {
  const calls = [];
  const record = (name) => (...args) => {
    calls.push([name, args[0]]);
    throw new Error(`network call blocked: ${name}`);
  };
  const origFetch = globalThis.fetch;
  const origHttpRequest = http.request, origHttpGet = http.get;
  const origHttpsRequest = https.request, origHttpsGet = https.get;
  const origConnect = net.connect;
  globalThis.fetch = record("fetch");
  http.request = record("http.request");
  http.get = record("http.get");
  https.request = record("https.request");
  https.get = record("https.get");
  net.connect = record("net.connect");
  try {
    for (const env of [{}, { PAYMENTS_MODE: "LIVE" }, { PAYMENTS_MODE: "true" }, { PAYMENTS_MODE: "sandbox" }]) {
      const dir = tmp();
      const adapter = createPaymentAdapter({ dir, env });
      assert.equal(adapter.mode, "sandbox", `env ${JSON.stringify(env)} must select sandbox`);
      const payments = createPayments({ dir, adapter, getOrder: order100 });
      const c = await payments.charge({ idempotencyKey: "k", orderId: "o1", amountUsd: 50 });
      const r = await payments.refund({ idempotencyKey: "r", orderId: "o1", amountUsd: 10 });
      assert.equal(c.ok, true);
      assert.equal(r.ok, true);
    }

    const liveDir = tmp();
    const live = createPaymentAdapter({ dir: liveDir, env: { PAYMENTS_MODE: "live" } });
    assert.equal(live.mode, "live");
    assert.throws(() => live.charge({ key: "k", orderId: "o1", amountUsd: 50 }), PaymentsLiveDisabled);
    assert.throws(() => live.refund({ key: "k", orderId: "o1", amountUsd: 50 }), PaymentsLiveDisabled);

    assert.deepEqual(calls, [], "no network call may be attempted");
  } finally {
    globalThis.fetch = origFetch;
    http.request = origHttpRequest;
    http.get = origHttpGet;
    https.request = origHttpsRequest;
    https.get = origHttpsGet;
    net.connect = origConnect;
  }
});
