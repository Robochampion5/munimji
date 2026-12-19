import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, detectLang } from "../src/lang/index.mjs";

test("amounts in rupees, paise and k suffix", () => {
  assert.deepEqual(parseAmount("500"), { minor: 50000 });
  assert.deepEqual(parseAmount("Rs 500"), { minor: 50000 });
  assert.deepEqual(parseAmount("rs.500"), { minor: 50000 });
  assert.deepEqual(parseAmount("Rs. 500"), { minor: 50000 });
  assert.deepEqual(parseAmount("₹750"), { minor: 75000 });
  assert.deepEqual(parseAmount("2k"), { minor: 200000 });
  assert.deepEqual(parseAmount("2.5k"), { minor: 250000 });
  assert.deepEqual(parseAmount("2K"), { minor: 200000 });
  assert.deepEqual(parseAmount("Rs 1,200"), { minor: 120000 });
  assert.deepEqual(parseAmount("12,00,000"), { minor: 120000000 });
  assert.deepEqual(parseAmount("99.5"), { minor: 9950 });
  assert.deepEqual(parseAmount("0.1 rs"), { minor: 10 });
});

test("no float residue and no amount", () => {
  assert.equal(parseAmount("1.1k").minor, 110000);
  assert.equal(parseAmount("0.29").minor, 29);
  assert.equal(Number.isInteger(parseAmount("7.77k").minor), true);
  assert.equal(parseAmount("kal bhej dunga"), undefined);
  assert.equal(parseAmount(""), undefined);
  assert.equal(parseAmount(undefined), undefined);
});

test("numbers inside ids and dates are not amounts", () => {
  assert.equal(parseAmount("ord-206b"), undefined);
  assert.equal(parseAmount("key pay-7"), undefined);
  assert.equal(parseAmount("2026-12-21"), undefined);
  assert.equal(parseAmount("30/12/2026"), undefined);
  assert.deepEqual(parseAmount("ord-206b ko 300 bheje"), { minor: 30000 });
  assert.deepEqual(parseAmount("2026-12-21 ke liye 40"), { minor: 4000 });
});

test("two different amounts are ambiguous, the same amount twice is not", () => {
  assert.deepEqual(parseAmount("500 ya 700"), { ambiguous: true });
  assert.deepEqual(parseAmount("Rs 500 aur 2k"), { ambiguous: true });
  assert.deepEqual(parseAmount("500 500"), { minor: 50000 });
});

test("detectLang: English, Hinglish and Devanagari", () => {
  assert.equal(detectLang("I will pay 400 on Friday"), "en");
  assert.equal(detectLang("proof Rahul"), "en");
  assert.equal(detectLang("main kal 500 bhej dunga"), "hi");
  assert.equal(detectLang("Rahul ka kitna baaki hai"), "hi");
  assert.equal(detectLang("राहुल ने 500 भेजे"), "hi");
  assert.equal(detectLang(""), "en");
  assert.equal(detectLang(undefined), "en");
});
