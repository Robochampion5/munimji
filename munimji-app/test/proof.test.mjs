// Unit tests for promise proof (src/proof.mjs). Pure functions: no clock, no network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findProof, describeProof, customerByPhone } from "../src/proof.mjs";

const TZ = "Asia/Kolkata";
const rahul = { id: "cust-101", shopId: "shop-1", name: "Rahul Sharma", phone: "919800000101" };
const verma = { id: "cust-105", shopId: "shop-1", name: "Rahul Verma", phone: "919800000105" };
const priya = { id: "cust-104", shopId: "shop-1", name: "Priya Iyer", phone: "919800000104" };

const pSourced = {
  id: "prm-p1", shopId: "shop-1", customerId: "cust-101", orderId: "ord-p1", amountUsd: 800,
  madeAt: "2026-12-18T10:30:00Z", promisedBy: "2026-12-21", status: "confirmed", followups: 0,
  source: { text: "Main 15 tarikh ko 800 de dunga", sender: "919800000101", at: "2026-12-18T10:30:00Z" },
};
const pNoSource = {
  id: "prm-p3", shopId: "shop-1", customerId: "cust-105", orderId: "ord-p3", amountUsd: 350,
  madeAt: "2026-12-18T09:00:00Z", promisedBy: "2026-12-21", status: "confirmed", followups: 0,
};

test("findProof returns the customer's promise", () => {
  const r = findProof({ promises: [pSourced], customer: rahul });
  assert.equal(r.promise.id, "prm-p1");
  assert.equal(r.none, undefined);
});

test("findProof says none when the customer has no promise", () => {
  assert.deepEqual(findProof({ promises: [pSourced], customer: priya }), { none: true });
  assert.deepEqual(findProof({ promises: [], customer: rahul }), { none: true });
});

test("findProof never returns another customer's promise (cross-customer leak)", () => {
  const r = findProof({ promises: [pNoSource], customer: rahul });
  assert.deepEqual(r, { none: true });
  const v = findProof({ promises: [pSourced], customer: verma });
  assert.deepEqual(v, { none: true });
});

test("findProof ignores promises from another shop", () => {
  const other = { ...pSourced, id: "prm-x", shopId: "shop-2" };
  assert.deepEqual(findProof({ promises: [other], customer: rahul }), { none: true });
});

test("findProof: multiple promises, latest madeAt wins regardless of array order", () => {
  const older = { ...pSourced, id: "prm-old", madeAt: "2026-12-10T10:00:00Z", source: { text: "old", sender: "owner", at: "2026-12-10T10:00:00Z" } };
  const newer = { ...pSourced, id: "prm-new", madeAt: "2026-12-18T10:00:00Z", source: { text: "new", sender: "owner", at: "2026-12-18T10:00:00Z" } };
  assert.equal(findProof({ promises: [newer, older], customer: rahul }).promise.id, "prm-new");
  assert.equal(findProof({ promises: [older, newer], customer: rahul }).promise.id, "prm-new");
});

test("findProof can narrow to one orderId and says none when that order has no promise", () => {
  const other = { ...pSourced, id: "prm-o2", orderId: "ord-other", madeAt: "2026-12-19T10:00:00Z" };
  assert.equal(findProof({ promises: [pSourced, other], customer: rahul, orderId: "ord-p1" }).promise.id, "prm-p1");
  assert.deepEqual(findProof({ promises: [pSourced], customer: rahul, orderId: "ord-zzz" }), { none: true });
});

test("findProof rejects bad arguments with a clear error", () => {
  assert.throws(() => findProof({ promises: null, customer: rahul }), /promises must be an array/);
  assert.throws(() => findProof({ promises: [], customer: {} }), /customer with id is required/);
});

test("describeProof quotes the source text verbatim with sender, local time and amount", () => {
  const out = describeProof({ found: findProof({ promises: [pSourced], customer: rahul }), customer: rahul, tz: TZ, lang: "en", currency: "INR" });
  assert.ok(out.includes('"Main 15 tarikh ko 800 de dunga"'));
  assert.ok(out.includes("2026-12-18 16:00"), out); // 10:30Z is 16:00 in Asia/Kolkata
  assert.ok(out.includes("from Rahul Sharma"));
  assert.ok(out.includes("prm-p1"));
  assert.ok(out.includes("₹800"));
  assert.ok(out.includes("2026-12-21"));
});

test("describeProof names the owner when the owner wrote the promise", () => {
  const p = { ...pSourced, source: { text: "Kal paisa dena", sender: "owner", at: "2026-12-18T10:30:00Z" } };
  const out = describeProof({ found: { promise: p }, customer: rahul, tz: TZ });
  assert.ok(out.includes("from owner"));
  assert.ok(out.includes('"Kal paisa dena"'));
});

test("describeProof labels a sender that is neither owner nor this customer as unknown", () => {
  const p = { ...pSourced, source: { text: "stranger text", sender: "919800000199", at: "2026-12-18T10:30:00Z" } };
  const out = describeProof({ found: { promise: p }, customer: rahul, tz: TZ });
  assert.ok(out.includes("from unknown sender"));
  assert.ok(!out.includes("Rahul Sharma"));
});

test("describeProof defaults currency to USD", () => {
  const out = describeProof({ found: { promise: pSourced }, customer: rahul, tz: TZ });
  assert.ok(out.includes("$800"), out);
});

test("describeProof uses the local date for a late-night UTC timestamp", () => {
  const p = { ...pSourced, source: { text: "x", sender: "owner", at: "2026-12-17T20:30:00Z" } };
  const out = describeProof({ found: { promise: p }, customer: rahul, tz: TZ });
  assert.ok(out.includes("2026-12-18 02:00"), out);
});

test("describeProof with no stored source says so and never invents a quote", () => {
  const out = describeProof({ found: findProof({ promises: [pNoSource], customer: verma }), customer: verma, tz: TZ, lang: "en" });
  assert.ok(out.includes("no stored message"));
  assert.ok(out.includes("prm-p3"));
  assert.ok(out.includes("Rahul Verma"));
  assert.ok(!out.includes('"'));
  assert.ok(!out.includes("“"));
});

test("describeProof hi with no source keeps the Hinglish refusal and no quote", () => {
  const out = describeProof({ found: { promise: pNoSource }, customer: verma, tz: TZ, lang: "hi" });
  assert.equal(out, "Aapke records mein no stored message for prm-p3: main kuch invent nahi karunga.");
});

test("describeProof hi with source gives Hinglish framing but the quote stays verbatim", () => {
  const out = describeProof({ found: { promise: pSourced }, customer: rahul, tz: TZ, lang: "hi" });
  assert.ok(out.includes('"Main 15 tarikh ko 800 de dunga"'));
  assert.ok(out.includes("ne likha"));
  assert.ok(out.includes("2026-12-18 16:00"));
});

test("describeProof with no promise on record says so", () => {
  const out = describeProof({ found: { none: true }, customer: priya, tz: TZ, lang: "en" });
  assert.equal(out, "There is no promise on record for Priya Iyer.");
  const hi = describeProof({ found: { none: true }, customer: priya, tz: TZ, lang: "hi" });
  assert.ok(hi.includes("Priya Iyer"));
  assert.ok(!hi.includes('"'));
});

test("describeProof falls back to madeAt when source.at is missing", () => {
  const p = { ...pSourced, source: { text: "hello", sender: "owner" } };
  const out = describeProof({ found: { promise: p }, customer: rahul, tz: TZ });
  assert.ok(out.includes("2026-12-18 16:00"));
});

test("describeProof rejects missing arguments with a clear error", () => {
  assert.throws(() => describeProof({ customer: rahul, tz: TZ }), /found is required/);
  assert.throws(() => describeProof({ found: { none: true } }), /customer with name is required/);
});

test("customerByPhone matches on the last 10 digits, ignoring +, spaces and dashes", () => {
  const customers = [rahul, priya, verma];
  assert.equal(customerByPhone(customers, "+91 98000-00101"), rahul);
  assert.equal(customerByPhone(customers, "919800000104"), priya);
  assert.equal(customerByPhone(customers, "9800000105"), verma);
  assert.equal(customerByPhone(customers, "+91-98000 00105"), verma);
});

test("customerByPhone returns undefined for an unknown, empty or short number", () => {
  const customers = [rahul, priya];
  assert.equal(customerByPhone(customers, "919800000199"), undefined);
  assert.equal(customerByPhone(customers, ""), undefined);
  assert.equal(customerByPhone(customers, undefined), undefined);
  assert.equal(customerByPhone(customers, "12345"), undefined);
});

test("customerByPhone refuses to guess when two customers share a number", () => {
  const dup = { ...priya, id: "cust-dup", name: "Other Person" };
  assert.equal(customerByPhone([priya, dup], "919800000104"), undefined);
});

test("customerByPhone rejects a non-array customers argument", () => {
  assert.throws(() => customerByPhone(null, "919800000104"), /customers must be an array/);
});
