import assert from "node:assert/strict";
import { test } from "node:test";
import { BEATS, TOUR_BEATS, CONSTANTS, SCRIPT_VERSION, totalMs } from "../src/ui/demo-script.mjs";

const TABS = ["inbox", "khata", "trace", "evals", "runlog"];
const IDS = ["briefing", "promise", "followup", "payment", "refund-over", "duplicate", "crash", "evals", "runlog"];

test("script version and constants", () => {
  assert.equal(SCRIPT_VERSION, 1);
  assert.deepEqual(CONSTANTS, { typeMsPerChar: 30, replyWaitMs: 1500 });
});

test("the nine beats, in order", () => {
  assert.deepEqual(BEATS.map((b) => b.id), IDS);
});

test("every beat has the contract shape", () => {
  for (const b of BEATS) {
    assert.equal(typeof b.title, "string");
    assert.ok(b.title.length > 0, `${b.id} title`);
    assert.equal(typeof b.narration, "string");
    assert.ok(b.narration.length > 0 && b.narration.length <= 140, `${b.id} narration length`);
    assert.ok(TABS.includes(b.tab), `${b.id} tab`);
    assert.ok(Number.isInteger(b.holdMs) && b.holdMs > 0, `${b.id} holdMs`);
    assert.ok(Array.isArray(b.steps) && b.steps.length > 0, `${b.id} steps`);
  }
});

test("every step has a valid shape", () => {
  for (const b of BEATS) {
    for (const s of b.steps) {
      const where = `${b.id} ${s.do}`;
      if (s.do === "say") {
        assert.ok(["owner", "customer"].includes(s.actor), `${where} actor`);
        assert.ok(typeof s.text === "string" && s.text.length > 0, `${where} text`);
        if (s.expect !== undefined) assert.equal(typeof s.expect, "string", `${where} expect`);
        assert.deepEqual(Object.keys(s).sort(), s.expect === undefined ? ["actor", "do", "text"] : ["actor", "do", "expect", "text"], `${where} keys`);
      } else if (s.do === "briefing" || s.do === "crash") {
        assert.deepEqual(Object.keys(s), ["do"], `${where} keys`);
      } else if (s.do === "customer") {
        assert.ok(typeof s.customerId === "string" && s.customerId.startsWith("cust-"), `${where} customerId`);
      } else if (s.do === "approve") {
        assert.ok(["followup", "payment_record", "refund"].includes(s.kind), `${where} kind`);
      } else if (s.do === "tab") {
        assert.ok(TABS.includes(s.tab), `${where} tab`);
      } else {
        assert.fail(`unknown step ${s.do}`);
      }
    }
  }
});

test("every expect compiles as a RegExp", () => {
  for (const b of BEATS) for (const s of b.steps) if (s.expect !== undefined) assert.doesNotThrow(() => new RegExp(s.expect), `${b.id}: ${s.expect}`);
});

test("no beat text mentions WhatsApp or calls the brain an AI model", () => {
  const all = JSON.stringify(BEATS);
  assert.doesNotMatch(all, /whatsapp/i);
  assert.doesNotMatch(all, /AI-powered/i);
});

test("total at 1x is between 100 s and 115 s (about 30% under the old 152 s)", () => {
  const t = totalMs(BEATS, 1);
  assert.ok(t >= 100000 && t <= 115000, `total ${t}`);
});

test("2x and 0.5x divide the 1x total", () => {
  const t = totalMs(BEATS, 1);
  assert.equal(totalMs(BEATS, 2), Math.round(t / 2));
  assert.equal(totalMs(BEATS, 0.5), Math.round(t / 0.5));
  assert.ok(Math.abs(totalMs(BEATS, 2) - t / 2) < t * 0.05);
  assert.ok(Math.abs(totalMs(BEATS, 0.5) - t * 2) < t * 0.05);
});

test("totalMs follows the formula on a tiny script", () => {
  const beats = [{ holdMs: 1000, steps: [{ do: "say", actor: "owner", text: "abcd" }, { do: "briefing" }] }];
  // 4 chars * 30 + 1500 for the say, 1500 for the briefing, 1000 hold
  assert.equal(totalMs(beats), 120 + 1500 + 1500 + 1000);
  assert.equal(totalMs(beats, 2), Math.round((120 + 1500 + 1500 + 1000) / 2));
});

test("run log beat holds briefly: the result is cached, nothing is computed", () => {
  const runlog = BEATS.find((b) => b.id === "runlog");
  assert.ok(runlog.holdMs <= 5000, `runlog holdMs ${runlog.holdMs}`);
  assert.deepEqual(runlog.steps, [{ do: "tab", tab: "runlog" }]);
});

test("totals at 1x, 1.5x, 0.5x and 2x", () => {
  assert.equal(totalMs(BEATS, 1), 107410);
  assert.equal(totalMs(BEATS, 1.5), 71607);
  assert.equal(totalMs(BEATS, 0.5), 214820);
  assert.equal(totalMs(BEATS, 2), 53705);
});

test("full tour: shape, narration length, new steps and tab order", () => {
  assert.equal(TOUR_BEATS.length, 17);
  assert.equal(new Set(TOUR_BEATS.map((b) => b.id)).size, 17);
  for (const b of TOUR_BEATS) {
    assert.ok(b.narration.length > 0 && b.narration.length <= 140, `${b.id} narration`);
    assert.ok(TABS.includes(b.tab) && Number.isInteger(b.holdMs) && b.steps.length > 0, b.id);
    for (const s of b.steps) {
      if (s.do === "say") assert.ok(["owner", "customer"].includes(s.actor) && s.text, b.id);
      else if (s.do === "clock") assert.match(s.set, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/, b.id);
      else if (s.do === "mode") assert.equal(s.dev, true, b.id);
      else assert.ok(["briefing", "customer", "approve", "tab"].includes(s.do), `${b.id} ${s.do}`);
      if (s.expect !== undefined) assert.doesNotThrow(() => new RegExp(s.expect), `${b.id}: ${s.expect}`);
    }
  }
  assert.deepEqual(TOUR_BEATS.slice(-5).map((b) => b.tab), ["inbox", "khata", "trace", "evals", "runlog"]);
  assert.doesNotMatch(JSON.stringify(TOUR_BEATS), /whatsapp|AI-powered/i);
});

test("full tour is about 2:30 at 1x and each Developer tab is on screen for 3 s", () => {
  assert.equal(totalMs(TOUR_BEATS, 1), 149930);
  assert.equal(totalMs(TOUR_BEATS, 2), 74965);
  for (const b of TOUR_BEATS.slice(-5)) assert.equal(totalMs([b]) - (b.steps.length - 1) * CONSTANTS.replyWaitMs, 3000, b.id);
});
