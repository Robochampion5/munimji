import assert from "node:assert/strict";
import { test } from "node:test";
import { maskPhone, maskPhones, redactDeep } from "../src/security/redact.mjs";

test("maskPhone keeps the last four digits", () => {
  assert.equal(maskPhone("919800000101"), "••••0101");
  assert.equal(maskPhone("+91 98000-00101"), "••••0101");
});

test("maskPhones masks phone-like runs", () => {
  assert.equal(maskPhones("call +91 98000-00101 now"), "call ••••0101 now");
  assert.equal(maskPhones("919800000101"), "••••0101");
  assert.equal(maskPhones("to 98000.00101"), "to ••••0101");
  assert.equal(maskPhones("a 98000 00101 b"), "a ••••0101 b");
});

test("maskPhones leaves order ids, amounts and dates alone", () => {
  const text = "order ord-34 is ₹1200 on 2026-12-20, ord-1234567 is fine";
  assert.equal(maskPhones(text), text);
  assert.equal(maskPhones("ord-34"), "ord-34");
  assert.equal(maskPhones("₹1200"), "₹1200");
  assert.equal(maskPhones("2026-12-20"), "2026-12-20");
  assert.equal(maskPhones("1234567"), "1234567"); // 7 digits: below the limit
});

test("maskPhones masks a digit run longer than 15 as one run", () => {
  assert.equal(maskPhones("x 1234567890123456789 y"), "x ••••6789 y");
});

test("maskPhones on 100k characters runs under 50 ms", () => {
  const inputs = ["9 ".repeat(50000), "1-".repeat(50000), "12345678".repeat(12500) + "x", "a".repeat(100000)];
  for (const input of inputs) {
    const start = performance.now();
    maskPhones(input);
    const ms = performance.now() - start;
    assert.ok(ms < 50, `took ${ms.toFixed(1)} ms`);
  }
});

test("redactDeep returns a deep copy and does not mutate the input", () => {
  const input = { msg: "call 919800000101", list: ["98000-00101", { n: 1200, ok: true, nil: null }], count: 3 };
  const snapshot = JSON.stringify(input);
  const out = redactDeep(input);
  assert.equal(JSON.stringify(input), snapshot);
  assert.notEqual(out, input);
  assert.notEqual(out.list, input.list);
  assert.deepEqual(out, { msg: "call ••••0101", list: ["••••0101", { n: 1200, ok: true, nil: null }], count: 3 });
});

test("redactDeep applies a custom fn to strings only", () => {
  const out = redactDeep({ a: "x", b: [1, "y"] }, (s) => s.toUpperCase());
  assert.deepEqual(out, { a: "X", b: [1, "Y"] });
});

test("redactDeep keeps a __proto__ key as a plain key", () => {
  const input = JSON.parse('{"__proto__":"919800000101"}');
  const out = redactDeep(input);
  assert.equal(Object.keys(out)[0], "__proto__");
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(out.__proto__, "••••0101");
});

test("redactDeep depth cap: values deeper than 20 become [deep]", () => {
  let deep = "919800000101";
  for (let i = 0; i < 30; i++) deep = { x: deep };
  let node = redactDeep(deep);
  let depth = 0;
  while (node && typeof node === "object") {
    node = node.x;
    depth++;
  }
  assert.equal(node, "[deep]");
  assert.equal(depth, 21);
});

test("redactDeep survives a cycle through the depth cap", () => {
  const cyc = { s: "919800000101" };
  cyc.self = cyc;
  const out = redactDeep(cyc);
  assert.equal(out.s, "••••0101");
  assert.equal(out.self.self.s, "••••0101");
});

test("maskPhones leaves dates, times, amounts and ids alone", async () => {
  const { maskPhones } = await import("../src/security/redact.mjs");
  for (const t of ["2026-12-20", "2026-12-20 09:30", "2026-12-20T09:30:00Z", "2026-12-20T09:30:00.000+05:30", "20-12-2026", "ord-12 cust-5 ₹5000", "promised 2026-12-20 09:30, from Rahul"]) {
    assert.equal(maskPhones(t), t);
  }
});

test("maskPhones masks phone-shaped numbers to the last 4 digits", async () => {
  const { maskPhones } = await import("../src/security/redact.mjs");
  assert.equal(maskPhones("+91 98765 43210"), "••••3210");
  assert.equal(maskPhones("919876543210"), "••••3210");
  assert.equal(maskPhones("15550000901"), "••••0901");
});

test("maskPhones masks only the phone when a date is in the same message", async () => {
  const { maskPhones } = await import("../src/security/redact.mjs");
  assert.equal(maskPhones("on 2026-12-20 09:30 call 919876543210 about ord-12"), "on 2026-12-20 09:30 call ••••3210 about ord-12");
});

test("an amount right before a date stays readable", () => {
  for (const t of ["order ord-33 ka ₹400 2026-12-15 ko dena tha", "$285.50 2026-12-15", "₹400 2026-12-15 09:30", "Rs. 400 2026-12-15", "INR 1200 2026-12-15"]) assert.equal(maskPhones(t), t);
});

test("the amount rule lets no phone number through", () => {
  // Each phone number, next to an amount and a date or written so that part of it looks like one.
  for (const [t, want] of [
    ["₹400 2026-12-15 98765 43210", "₹400 2026-12-15 ••••3210"],
    ["₹400 919876543210", "₹••••3210"],
    ["₹919876543210 2026-12-15", "₹••••1215"],
    ["400 2026-12-15", "••••1215"], // no currency sign: could be a landline, so it is still masked
    ["+91 2026-12-15", "••••1215"],
    ["2026-12-1598", "••••1598"],
    ["₹91 2026-12-1598", "₹••••1598"],
    ["9876-54-3210", "••••3210"],
    ["9876-12-1534", "••••1534"],
    ["98-76-5432", "••••5432"],
    ["98.76.5432.10", "••••3210"],
    ["2026-12-15-9876", "••••9876"],
    ["20-12-2026-98", "••••2698"],
    ["2026-12-15T09:30:00.9198765432", "2026-12-15T09:30:00.••••5432"]
  ]) assert.equal(maskPhones(t), want, t);
});
