import assert from "node:assert/strict";
import { test } from "node:test";
import { SecError } from "../src/security/errors.mjs";
import { ID_RE, LIMITS, parseJsonBody, validateId, validateText } from "../src/security/limits.mjs";

function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof SecError, `expected SecError, got ${err}`);
    return { code: err.code, status: err.status };
  }
  assert.fail("expected a throw");
}

test("SecError carries status, code and message", () => {
  const err = new SecError(418, "teapot", "short and stout");
  assert.ok(err instanceof Error);
  assert.equal(err.status, 418);
  assert.equal(err.code, "teapot");
  assert.equal(err.message, "short and stout");
});

test("LIMITS has the contract values", () => {
  assert.deepEqual(LIMITS, { messageChars: 2000, bodyBytes: 16384, jsonDepth: 6, jsonKeys: 64, idChars: 40, ratePerMinute: 30 });
});

test("validateText returns valid text unchanged", () => {
  const s = "  hello\nworld\tok  ";
  assert.equal(validateText(s), s);
  assert.equal(validateText("₹1200 for ord-34"), "₹1200 for ord-34");
});

test("validateText: not_text", () => {
  assert.deepEqual(codeOf(() => validateText(42)), { code: "not_text", status: 400 });
  assert.deepEqual(codeOf(() => validateText(null)), { code: "not_text", status: 400 });
});

test("validateText: empty after trim", () => {
  assert.deepEqual(codeOf(() => validateText("")), { code: "empty", status: 400 });
  assert.deepEqual(codeOf(() => validateText(" \n\t ")), { code: "empty", status: 400 });
});

test("validateText: too_long counts code points, 2000 ok, 2001 rejected", () => {
  assert.equal(validateText("a".repeat(2000)).length, 2000);
  assert.deepEqual(codeOf(() => validateText("a".repeat(2001))), { code: "too_long", status: 400 });
});

test("validateText: an emoji counts as one code point", () => {
  assert.equal(validateText("😀".repeat(2000)).length, 4000);
  assert.deepEqual(codeOf(() => validateText("😀".repeat(2001))), { code: "too_long", status: 400 });
});

test("validateText: control_chars including null byte", () => {
  assert.deepEqual(codeOf(() => validateText("ab\u0000cd")), { code: "control_chars", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a\u0007b")), { code: "control_chars", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a\u000Bb")), { code: "control_chars", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a\u001Fb")), { code: "control_chars", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a\u007Fb")), { code: "control_chars", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a\u009Fb")), { code: "control_chars", status: 400 });
});

test("validateText: newline, tab, carriage return rules", () => {
  assert.equal(validateText("line1\nline2\tcol"), "line1\nline2\tcol");
  assert.deepEqual(codeOf(() => validateText("a\u000Cb")), { code: "control_chars", status: 400 });
});

test("validateText: bad_unicode for a lone surrogate", () => {
  assert.deepEqual(codeOf(() => validateText(`ok${String.fromCharCode(0xd800)}`)), { code: "bad_unicode", status: 400 });
  assert.deepEqual(codeOf(() => validateText(String.fromCharCode(0xdc00) + "x")), { code: "bad_unicode", status: 400 });
});

test("validateText: bidi_override", () => {
  assert.deepEqual(codeOf(() => validateText("pay‮in")), { code: "bidi_override", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a⁦b")), { code: "bidi_override", status: 400 });
  assert.deepEqual(codeOf(() => validateText("a⁩b")), { code: "bidi_override", status: 400 });
});

test("validateId accepts the contract examples", () => {
  for (const id of ["ord-34", "inb-7", "cust-r", "shop-in", "tr-12", "ui-crash-3"]) {
    assert.equal(validateId(id), id);
  }
  assert.deepEqual(codeOf(() => validateId("x", "shop")), { code: "bad_id", status: 400 });
});

test("validateId rejects bad ids with bad_id", () => {
  const bad = ["../etc/passwd", "a/b", "ord_34", "Ord-34", "ORD-34", "", "ord-1\n", "a".repeat(41), "ord", "ord-1-2-3-4"];
  for (const id of bad) assert.deepEqual(codeOf(() => validateId(id)), { code: "bad_id", status: 400 }, JSON.stringify(id));
  assert.deepEqual(codeOf(() => validateId(34)), { code: "bad_id", status: 400 });
  assert.deepEqual(codeOf(() => validateId(undefined)), { code: "bad_id", status: 400 });
  assert.deepEqual(codeOf(() => validateId(["ord-34"])), { code: "bad_id", status: 400 });
  assert.ok(ID_RE.test("ord-34"));
});

test("parseJsonBody: empty body is {}", () => {
  assert.deepEqual(parseJsonBody(""), {});
  assert.deepEqual(parseJsonBody("   "), {});
  assert.deepEqual(parseJsonBody(Buffer.alloc(0)), {});
});

test("parseJsonBody parses a normal object and accepts a Buffer", () => {
  assert.deepEqual(parseJsonBody('{"a":1,"b":[1,{"c":"d"}]}'), { a: 1, b: [1, { c: "d" }] });
  assert.deepEqual(parseJsonBody(Buffer.from('{"x":true}')), { x: true });
});

test("parseJsonBody: body_too_large 413", () => {
  assert.deepEqual(codeOf(() => parseJsonBody(`{"a":"${"x".repeat(16400)}"}`)), { code: "body_too_large", status: 413 });
  assert.deepEqual(codeOf(() => parseJsonBody(Buffer.alloc(16385, 32))), { code: "body_too_large", status: 413 });
  assert.deepEqual(codeOf(() => parseJsonBody('{"a":"xxxx"}', { maxBytes: 5 })), { code: "body_too_large", status: 413 });
});

test("parseJsonBody: bad_json 400", () => {
  assert.deepEqual(codeOf(() => parseJsonBody("{nope")), { code: "bad_json", status: 400 });
});

test("parseJsonBody: array or scalar top level is not_object", () => {
  assert.deepEqual(codeOf(() => parseJsonBody("[1,2]")), { code: "not_object", status: 400 });
  assert.deepEqual(codeOf(() => parseJsonBody("42")), { code: "not_object", status: 400 });
  assert.deepEqual(codeOf(() => parseJsonBody("null")), { code: "not_object", status: 400 });
  assert.deepEqual(codeOf(() => parseJsonBody('"s"')), { code: "not_object", status: 400 });
});

test("parseJsonBody: too_deep (6 container levels ok, 7 rejected)", () => {
  const ok = '{"a":{"b":{"c":{"d":{"e":{"f":1}}}}}}';
  assert.ok(parseJsonBody(ok));
  const deep = '{"a":{"b":{"c":{"d":{"e":{"f":{"g":1}}}}}}}';
  assert.deepEqual(codeOf(() => parseJsonBody(deep)), { code: "too_deep", status: 400 });
  assert.deepEqual(codeOf(() => parseJsonBody('{"a":[[[[[[[1]]]]]]]}')), { code: "too_deep", status: 400 });
});

test("parseJsonBody: too_many_keys counts keys over all objects", () => {
  const many = JSON.stringify(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])));
  assert.deepEqual(codeOf(() => parseJsonBody(many)), { code: "too_many_keys", status: 400 });
  const exact = JSON.stringify(Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, i])));
  assert.equal(Object.keys(parseJsonBody(exact)).length, 64);
  const nested = JSON.stringify({ a: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x${i}`, i])), b: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`y${i}`, i])) });
  assert.deepEqual(codeOf(() => parseJsonBody(nested)), { code: "too_many_keys", status: 400 });
});

test("parseJsonBody: forbidden keys at any depth, including inside arrays", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    assert.deepEqual(codeOf(() => parseJsonBody(`{"${key}":1}`)), { code: "forbidden_key", status: 400 }, key);
    assert.deepEqual(codeOf(() => parseJsonBody(`{"a":{"${key}":1}}`)), { code: "forbidden_key", status: 400 }, key);
    assert.deepEqual(codeOf(() => parseJsonBody(`{"a":[{"${key}":1}]}`)), { code: "forbidden_key", status: 400 }, key);
  }
  // JSON.parse makes __proto__ an own key, so the walk must catch it
  assert.deepEqual(codeOf(() => parseJsonBody('{"__proto__":1}')), { code: "forbidden_key", status: 400 });
});

test("parseJsonBody: no prototype pollution", () => {
  assert.throws(() => parseJsonBody('{"__proto__":{"polluted":true}}'), SecError);
  assert.throws(() => parseJsonBody('{"a":{"constructor":{"prototype":{"polluted":true}}}}'), SecError);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
