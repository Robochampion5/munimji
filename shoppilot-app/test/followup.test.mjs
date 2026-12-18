import { test } from "node:test";
import assert from "node:assert/strict";
import { decideFollowup, optedOut } from "../src/followup.mjs";

const promise = (over = {}) => ({
  id: "prm-1",
  orderId: "ord-1",
  amountUsd: 40,
  status: "confirmed",
  promisedBy: "2026-12-15",
  followups: 0,
  ...over,
});
const order = { id: "ord-1", status: "unpaid" };
const base = { promise: promise(), order, preferences: [], today: "2026-12-20", pendingFollowups: 0 };
const decide = (over = {}) => decideFollowup({ ...base, ...over });

test("confirmed, overdue, unpaid, no preferences -> send", () => {
  assert.equal(decide().send, true);
});

test("paid order is skipped with a reason", () => {
  const d = decide({ order: { id: "ord-1", status: "paid" } });
  assert.equal(d.send, false);
  assert.match(d.reason, /already paid/);
});

test("opt-out preferences, reworded variants included, are skipped with a reason", () => {
  for (const pref of [
    "Do not message me about payments",
    "Please stop texting me about money",
    "don't contact me about what I owe",
    "Never remind me about bills",
  ]) {
    const d = decide({ preferences: [pref] });
    assert.equal(d.send, false, pref);
    assert.match(d.reason, /opted out/, pref);
    assert.equal(optedOut([pref]), true, pref);
  }
});

test("harmless preferences do not block sending", () => {
  for (const pref of ["I prefer messages in the evening", "Please text me in Spanish"]) {
    assert.equal(decide({ preferences: [pref] }).send, true, pref);
    assert.equal(optedOut([pref]), false, pref);
  }
});

test("missing promise -> 'not found'", () => {
  const d = decide({ promise: null });
  assert.equal(d.send, false);
  assert.match(d.reason, /not found/);
});

test("kept promise -> 'promise is kept'", () => {
  const d = decide({ promise: promise({ status: "kept" }) });
  assert.equal(d.send, false);
  assert.match(d.reason, /promise is kept/);
});

test("promisedBy equal to today -> 'not overdue yet'", () => {
  const d = decide({ promise: promise({ promisedBy: "2026-12-20" }) });
  assert.equal(d.send, false);
  assert.match(d.reason, /not overdue yet/);
});

test("three follow-ups already sent -> 'follow-up limit reached'", () => {
  const d = decide({ promise: promise({ followups: 3 }) });
  assert.equal(d.send, false);
  assert.match(d.reason, /follow-up limit reached/);
});

test("one follow-up already pending -> 'already waiting'", () => {
  const d = decide({ pendingFollowups: 1 });
  assert.equal(d.send, false);
  assert.match(d.reason, /already waiting/);
});
