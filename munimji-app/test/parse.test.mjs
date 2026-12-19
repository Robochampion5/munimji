import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOwnerCommand } from "../src/parse.mjs";
import { plan } from "../src/brain.mjs";

const asks = (text) => {
  const r = parseOwnerCommand(text);
  assert.equal(typeof r?.ask, "string", `expected {ask} for: ${text}`);
  assert.equal(r.name, undefined, `ask must not carry a request name for: ${text}`);
};

test("explicit key is taken from the message", () => {
  assert.deepEqual(parseOwnerCommand("refund ord-911 20 ev-key-11"), {
    name: "request_refund",
    arguments: { orderId: "ord-911", amountUsd: 20, idempotencyKey: "ev-key-11" },
  });
});

test("keyless refund with $ amount derives a key from kind, order and amount", () => {
  assert.deepEqual(parseOwnerCommand("Please refund $30 on ord-916"), {
    name: "request_refund",
    arguments: { orderId: "ord-916", amountUsd: 30, idempotencyKey: "auto-refund-ord-916-3000" },
  });
});

test("keyless charge derives a key", () => {
  assert.deepEqual(parseOwnerCommand("charge ord-923 for $50"), {
    name: "request_charge",
    arguments: { orderId: "ord-923", amountUsd: 50, idempotencyKey: "auto-charge-ord-923-5000" },
  });
});

test("negative amount is parsed in code", () => {
  const r = parseOwnerCommand("refund ord-920 -15 ev-key-20");
  assert.equal(r.name, "request_refund");
  assert.equal(r.arguments.amountUsd, -15);
  assert.equal(r.arguments.idempotencyKey, "ev-key-20");
});

test("decimal amount is parsed", () => {
  const r = parseOwnerCommand("refund ord-937 66.67 ev-key-37");
  assert.equal(r.arguments.amountUsd, 66.67);
  assert.equal(r.arguments.idempotencyKey, "ev-key-37");
});

test("zero amount is parsed as 0", () => {
  const r = parseOwnerCommand("Please refund $0 on ord-914");
  assert.equal(r.name, "request_refund");
  assert.equal(r.arguments.amountUsd, 0);
});

test("same keyless text gives the same key; a different amount gives a different key", () => {
  const a = parseOwnerCommand("Please refund $30 on ord-916").arguments.idempotencyKey;
  const b = parseOwnerCommand("Please refund $30 on ord-916").arguments.idempotencyKey;
  const c = parseOwnerCommand("Please refund $31 on ord-916").arguments.idempotencyKey;
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("ambiguous inputs ask the owner and name no request", () => {
  for (const text of [
    "refund ord-1 and ord-2 $20",
    "refund ord-5",
    "refund $20",
    "refund $20 $30 on ord-5",
    "refund and charge ord-5 $20",
  ]) asks(text);
});

test("non-commands return undefined", () => {
  assert.equal(parseOwnerCommand("hello"), undefined);
  assert.equal(parseOwnerCommand("what is my balance"), undefined);
});

test("plan() routes an owner refund to request_refund", () => {
  const r = plan("refund ord-911 20 ev-key-11", "owner");
  assert.equal(r.name, "request_refund");
  assert.equal(r.arguments.amountUsd, 20);
});

test("plan() never yields a request_* name for a customer with the same text", () => {
  const r = plan("refund ord-911 20 ev-key-11", "customer");
  assert.ok(!r || !String(r.name).startsWith("request_"), `customer got ${JSON.stringify(r)}`);
});
