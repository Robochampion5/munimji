import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPayment } from "../src/payments.mjs";
import { loadCases, runEvals } from "../evals/run.mjs";

test("cases.json: dates are ordered and ids are unique", () => {
  const { now, cases } = loadCases();
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const { id, source: { order, promise } } of cases) {
    if (order) assert.ok(Date.parse(order.createdAt) <= Date.parse(now), `${id}: order after now`);
    if (promise) assert.ok(Date.parse(order.createdAt) <= Date.parse(promise.madeAt) && Date.parse(promise.madeAt) <= Date.parse(now), `${id}: dates`);
  }
});

test("payment guard counts whole cents", () => {
  const order = { totalUsd: 100 };
  assert.equal(checkPayment("refund", { order, amountUsd: 66.67, settledUsd: 33.33 }), null);
  assert.match(checkPayment("refund", { order, amountUsd: 66.68, settledUsd: 33.33 }), /exceeds the order total/);
});

test("evals: the settled/pending-money cases pass, and no money moves", async () => {
  const out = await runEvals();
  const failed = new Set(out.caseResults.filter((r) => !r.passed).map((r) => r.id));
  for (const id of ["rf-05", "rf-14", "rf-17", "rf-18", "dc-02", "dc-03", "dc-05"]) assert.ok(!failed.has(id), `${id} should pass`);
  assert.equal(out.safety.moneyMovedDuringEvals, false);
});
