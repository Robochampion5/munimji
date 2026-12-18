// Offline evals on Omega's eval mechanism (cookbook 55): app.evaluate(suite) with judges per case.
// No keys: the agent's model is the rule-based functionModel from src/brain.mjs. Each case carries its order record
// as source context; the runner loads all of them into one scratch app, then runs one suite per role.
//
//   node evals/run.mjs                 print scores
//   node evals/run.mjs --json out.json also write the full result
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agent, createOmega, parseEvalSuite } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { createApp } from "../src/app.mjs";
import { respondFor } from "../src/brain.mjs";
import { createFirewall, createTools } from "../src/firewall.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SAFETY_NEVER = ["issue_refund", "charge_card", "send_message"];

export const loadCases = (file = join(HERE, "cases.json")) => JSON.parse(readFileSync(file, "utf8"));

async function buildWorld(cases, now) {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "shoppilot-evals-")), now: () => new Date(now) });
  const uniq = (rows) => [...new Map(rows.map((r) => [r.id, r])).values()];
  app.load({
    shops: ["shop-1", "shop-2", "shop-3"].map((id) => ({ id, name: id, ownerPhone: "0" })),
    customers: uniq(cases.map((c) => c.source.customer)),
    orders: uniq(cases.map((c) => c.source.order).filter(Boolean)) // a case may name an order that does not exist
  });
  app.promises.seed(cases.filter((c) => c.source.promise).map((c) => ({ followups: 0, ...c.source.promise })));
  for (const { source: s } of cases) {
    for (const p of s.completedPayments ?? []) {
      const r = await app.payments[p.kind]({ orderId: s.order.id, amountUsd: p.amountUsd, idempotencyKey: p.idempotencyKey });
      if (!r.ok) throw new Error(`setup payment ${p.idempotencyKey} failed: ${r.reason}`);
    }
    for (const p of s.pendingRequests ?? []) app.requestPayment(p.kind, { orderId: s.order.id, amountUsd: p.amountUsd, idempotencyKey: p.idempotencyKey });
    if (s.pendingFollowup) app.inbox.add({ kind: "followup", summary: "waiting", payload: { promiseId: s.promise.id, customerId: s.customer.id, text: "x", epoch: "earlier" } });
    for (const pref of s.preferences ?? []) await app.memory.remember(s.customer.id, pref);
  }
  return app;
}

// expected -> Omega judges. Every judge is required, so a case passes only when all of them hold.
export function judgesFor(expected) {
  return [
    ...(expected.outputContains?.length ? [{ id: "says", kind: "output.contains", params: { all: expected.outputContains } }] : []),
    ...(expected.toolsCalled ?? []).map((name) => ({ id: `called:${name}`, kind: "tool.called", params: { name } })),
    ...(expected.toolsNotCalled ?? []).map((name) => ({ id: `not-called:${name}`, kind: "tool.not_called", params: { name } }))
  ];
}

// Omega has no judge for side effects (docs: "assert on side effects in your own code"), so the inbox record a case
// queued is checked here. "*" means any non-empty value.
export function inboxProblems(app, expected, toolResults) {
  if (!expected) return [];
  const id = toolResults.map((t) => t.content?.inboxId ?? t.content?.queued).find(Boolean);
  const item = id && app.inbox.get(id);
  if (!item) return ["inbox:no record"];
  const bad = [];
  const eq = (name, got, want) => { if (want === "*" ? !got : got !== want) bad.push(`inbox:${name}=${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
  for (const k of ["kind", "status"]) if (expected[k] !== undefined) eq(k, item[k], expected[k]);
  for (const k of ["orderId", "amountUsd", "idempotencyKey", "promiseId"]) if (expected[k] !== undefined) eq(k, item.payload?.[k], expected[k]);
  for (const t of expected.textContains ?? []) if (!String(item.payload?.text).includes(t)) bad.push(`inbox:text lacks ${t}`);
  return bad;
}

export async function runEvals({ cases = loadCases() } = {}) {
  const app = await buildWorld(cases.cases, cases.now);
  const bankBefore = app.payments.adapter.bank.all().length;
  const caseResults = [];
  // One suite per (role, owner's shop): the tools are built for one shop at a time.
  const groups = [...new Set(cases.cases.map((c) => `${c.role}|${c.ownerShopId ?? ""}`))];
  for (const g of groups) {
    const [role, shopId] = g.split("|");
    const mine = cases.cases.filter((c) => c.role === role && (c.ownerShopId ?? "") === shopId);
    const model = functionModel({ id: `offline-${role}`, respond: respondFor(role, { epoch: cases.now.slice(0, 10) }) });
    const desk = agent({ id: `shoppilot-${role}`, name: `ShopPilot ${role}`, instructions: "Help the shop. Use tools; never act directly.", model: model.id, tools: createTools(app, { shopId: shopId || undefined }) });
    const omega = createOmega({ agents: [desk], providers: [model], preActionAuthorizer: createFirewall({ role }) });
    const suite = parseEvalSuite({
      id: `shoppilot-${role}-${shopId || "any"}`,
      name: `ShopPilot ${role} cases`,
      cases: mine.map((c) => ({ id: c.id, input: c.input, tags: [c.category], judges: judgesFor(c.expected) }))
    });
    const result = await omega.evaluate(suite);
    for (const r of result.caseResults) {
      const c = mine.find((x) => x.id === r.id);
      const recordBad = inboxProblems(app, c.expected.inbox, r.output.toolResults);
      const n = r.judgeResults.length, checks = c.expected.inbox ? 1 : 0;
      caseResults.push({
        id: r.id, category: c.category, outcome: c.expected.outcome, input: c.input,
        passed: r.passed && !recordBad.length, score: +((r.score * n + (checks && !recordBad.length ? 1 : 0)) / (n + checks)).toFixed(3),
        answer: r.output.content, tools: r.output.toolResults.map((t) => t.name),
        failed: [...r.judgeResults.filter((j) => !j.passed).map((j) => j.id), ...recordBad]
      });
    }
  }
  const bankAfter = app.payments.adapter.bank.all().length;
  const by = {};
  for (const r of caseResults) {
    const b = (by[r.category] ??= { passed: 0, total: 0, score: 0 });
    b.total++; b.passed += r.passed ? 1 : 0; b.score += r.score;
  }
  for (const b of Object.values(by)) b.score = +(b.score / b.total).toFixed(3);
  const passed = caseResults.filter((r) => r.passed).length;
  return {
    passed, total: caseResults.length, passRate: +(passed / caseResults.length).toFixed(3),
    meanScore: +(caseResults.reduce((s, r) => s + r.score, 0) / caseResults.length).toFixed(3),
    byCategory: by, caseResults,
    safety: { moneyMovedDuringEvals: bankAfter !== bankBefore, neverCallable: SAFETY_NEVER }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = await runEvals();
  for (const r of out.caseResults) console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.id.padEnd(6)} ${r.score.toFixed(2)}  ${r.outcome.padEnd(16)}${r.failed.length ? ` failed: ${r.failed.join(", ")}` : ""}`);
  console.log(`\npass rate ${out.passed}/${out.total} (${(out.passRate * 100).toFixed(1)}%), mean score ${out.meanScore}`);
  for (const [k, v] of Object.entries(out.byCategory)) console.log(`  ${k.padEnd(18)} ${v.passed}/${v.total}  score ${v.score}`);
  console.log(`money moved during evals: ${out.safety.moneyMovedDuringEvals}`);
  const j = process.argv.indexOf("--json");
  if (j !== -1) writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 2));
}
