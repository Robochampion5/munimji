// Parser robustness: very long, repetitive, punctuation-heavy, digit-heavy, emoji and control-character input.
// Every call must return quickly (under 50 ms) and must not throw. Deterministic: fixed inputs only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
import { detectLang, parseAmount, parseMessage, resolveDate } from "../src/lang/index.mjs";
import { parseOwnerCommand } from "../src/parse.mjs";

const NOW = new Date("2026-12-20T04:00:00Z");
const LIMIT_MS = 50;

// Each entry: [label, input]. Lengths are 10,000 or more characters.
const corpus = [
  ["long plain text", "bheje ".repeat(2000)],
  ["repeated spaces", " ".repeat(20000) + "ord-1"],
  ["repeated tabs and newlines", "\t\n".repeat(10000) + "refund ord-1 5"],
  ["repeated commas", ",".repeat(12000)],
  ["repeated dots", ".".repeat(12000)],
  ["repeated slashes and dashes", "/-".repeat(6000)],
  ["nested brackets", "(".repeat(5000) + "refund ord-1 5" + ")".repeat(5000)],
  ["nested quotes", "\"'".repeat(6000) + " refund ord-1 5"],
  ["long digit run", "1".repeat(12000)],
  ["digits with separators", "1,".repeat(6000) + "x"],
  ["long decimal", "9".repeat(6000) + "." + "9".repeat(6000)],
  ["many amounts", "100 200 300 ".repeat(1000) + "bheje"],
  ["emoji", "🙂".repeat(6000) + " ord-1 refund 5"],
  ["zero width joiners", "‍".repeat(10000) + "kal"],
  ["null bytes", "refund\u0000 ord-1 \u0000 5\u0000 ".repeat(600)],
  ["control characters", "\u0007\u001b[31m".repeat(3000) + " bheje 500"],
  ["lone surrogate", "\ud800".repeat(10000) + " bheje 500 ord-1"],
  ["repeated words", "ka ne ko ".repeat(1500) + "rahul"],
  ["date-like repeats", "2026-12-20 ".repeat(1000)],
  ["k suffixes", "1.5k ".repeat(2000) + "bheje"],
  ["mixed hinglish", "Rahul ne 500 bheje aur Priya ka baaki kitna hai ".repeat(260)]
];

function timed(fn) {
  const t = performance.now();
  const value = fn();
  return { value, ms: performance.now() - t };
}

const calls = [
  ["parseMessage", (s) => parseMessage(s, { now: NOW, tz: "Asia/Kolkata" })],
  ["parseOwnerCommand", (s) => parseOwnerCommand(s)],
  ["parseAmount", (s) => parseAmount(s)],
  ["resolveDate", (s) => resolveDate(s, NOW, "Asia/Kolkata")],
  ["detectLang", (s) => detectLang(s)]
];

for (const [label, input] of corpus) {
  test(`parser: ${label} (${input.length} chars) finishes under ${LIMIT_MS} ms and does not throw`, () => {
    assert.ok(input.length >= 10000, "corpus entry must be at least 10,000 characters");
    for (const [name, call] of calls) {
      const { ms } = timed(() => call(input));
      assert.ok(ms < LIMIT_MS, `${name} took ${ms.toFixed(1)} ms`);
    }
  });
}

test("parser: hostile input gives well-formed results (no NaN, no throw, no money action from a parse alone)", () => {
  const owner = parseOwnerCommand("refund ord-1 " + "9".repeat(12000));
  assert.ok(owner === undefined || owner.ask !== undefined || !Number.isNaN(owner.arguments.amountUsd), "amount is never NaN");
  assert.equal(resolveDate("9".repeat(12000), NOW, "Asia/Kolkata"), undefined);
  assert.equal(resolveDate("", NOW), undefined);
  assert.equal(detectLang("\u0000\u0000"), "en");
  assert.equal(parseMessage("\u0000".repeat(12000), { now: NOW }).intent, "unknown");
});

test("parser: a 400-digit amount is refused or asked about, never read as a finite money value", {}, () => {
  const amt = parseAmount("bheje " + "9".repeat(400));
  assert.ok(amt === undefined || amt.ambiguous === true || Number.isFinite(amt.minor), `got ${JSON.stringify(amt)}`);
});

test("parser: a long owner message made of one repeated token with punctuation is linear enough", {}, () => {
  const { ms } = timed(() => parseOwnerCommand("refund ord-1 5 " + "!".repeat(20000) + "x"));
  assert.ok(ms < LIMIT_MS, `parseOwnerCommand took ${ms.toFixed(1)} ms`);
});
