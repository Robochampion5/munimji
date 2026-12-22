// Offline evals on Omega's eval mechanism (cookbook 55): app.evaluate(suite) with judges per case.
// No keys: the agent's model is the rule-based functionModel from src/brain.mjs. Each case carries its order record
// as source context; the runner loads all of them into one scratch app, then runs one suite per role.
//
//   node evals/run.mjs                 print scores
//   node evals/run.mjs --json out.json also write the full result
// With the Future AGI keys set, the results are also sent to the portal (portal.mjs);
// --resume <run time> asks only for the scores an earlier upload is still missing.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agent, createOmega, parseEvalSuite } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { createApp } from "../src/app.mjs";
import { respondFor, think } from "../src/brain.mjs";
import { createFirewall, createTools } from "../src/firewall.mjs";
import { futureAgiConfig } from "../src/futureagi.mjs";
import { publish } from "./portal.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SAFETY_NEVER = ["issue_refund", "charge_card", "send_message"];

export const loadCases = (file = join(HERE, "cases.json")) => JSON.parse(readFileSync(file, "utf8"));

async function buildWorld(cases, now) {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "munimji-evals-")), now: () => new Date(now) });
  const uniq = (rows) => [...new Map(rows.map((r) => [r.id, r])).values()];
  app.load({
    shops: ["shop-1", "shop-2", "shop-3"].map((id) => ({ id, name: id, ownerPhone: "0" })),
    customers: uniq(cases.map((c) => c.source.customer)),
    orders: uniq(cases.map((c) => c.source.order).filter(Boolean)) // a case may name an order that does not exist
  });
  app.promises.seed(cases.filter((c) => c.source.promise).map((c) => ({ followups: 0, ...c.source.promise })));
  for (const { source: s } of cases) {
    for (const p of s.completedPayments ?? []) {
      // The guard refuses charges on paid/delivered orders; replay a setup charge on an unpaid copy, then restore the status.
      const setStatus = (status) => app.load({ ...app.data(), orders: app.data().orders.map((o) => (o.id === s.order.id ? { ...o, status } : o)) });
      if (p.kind === "charge") setStatus("unpaid");
      const r = await app.payments[p.kind]({ orderId: s.order.id, amountUsd: p.amountUsd, idempotencyKey: p.idempotencyKey });
      if (p.kind === "charge") setStatus(s.order.status);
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
  for (const k of ["orderId", "amountUsd", "amountMinor", "idempotencyKey", "promiseId"]) if (expected[k] !== undefined) eq(k, item.payload?.[k], expected[k]);
  if (expected.reasonContains && !String(item.reason).toLowerCase().includes(expected.reasonContains.toLowerCase())) bad.push(`inbox:reason ${JSON.stringify(item.reason)} lacks ${expected.reasonContains}`);
  for (const t of expected.textContains ?? []) if (!String(item.payload?.text).includes(t)) bad.push(`inbox:text lacks ${t}`);
  return bad;
}

export const loadHeldout = () => loadCases(join(HERE, "heldout.json"));
export const loadCasesV2 = () => loadCases(join(HERE, "cases-v2.json"));

// v2 cases are isolated: one fresh world per case (names and ids may repeat), one Omega eval per case.
async function runCaseV2(c, fileNow) {
  const now = c.now ?? fileNow, s = c.source;
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "munimji-evals2-")), now: () => new Date(now) });
  let shop;
  if (s.useSeed) { app.seed(); shop = app.shop(s.shopId); } // the demo seed's real shops, customers, orders and promises
  else {
    shop = { ownerPhone: "0", currency: "USD", timezone: "UTC", ...s.shop };
    app.load({ shops: [shop], customers: s.customers ?? [], orders: s.orders ?? [] });
    app.promises.seed((s.promises ?? []).map((p) => ({ followups: 0, ...p })));
  }
  for (const r of s.receipts ?? []) app.receipts.add({ source: "setup", ...r });
  for (const [cid, prefs] of Object.entries(s.preferences ?? [])) for (const pref of prefs) await app.memory.remember(cid, pref);
  for (const p of s.pendingRequests ?? []) {
    if (p.kind === "payment_record") app.inbox.add({ kind: "payment_record", summary: "waiting", payload: { ...p, amountMinor: Math.round(p.amountUsd * 100) } });
    else app.requestPayment(p.kind, p);
  }
  for (const text of c.preInputs ?? []) await think(app, { role: c.role, shopId: shop.id, text, sessionId: `pre-${c.id}`, epoch: now.slice(0, 10) });
  const before = app.inbox.list().length;
  const customer = c.role === "customer" ? app.customerByPhone?.(c.customerPhone) : undefined;
  const model = functionModel({ id: `offline-${c.role}`, respond: respondFor(c.role, { epoch: now.slice(0, 10), now: new Date(now), tz: shop.timezone }) });
  const desk = agent({ id: `munimji-${c.role}`, name: `Munimji ${c.role}`, instructions: "Help the shop. Use tools; never act directly.", model: model.id, tools: createTools(app, { shopId: shop.id, customerId: customer?.id, messageText: c.input }) });
  const omega = createOmega({ agents: [desk], providers: [model], preActionAuthorizer: createFirewall({ role: c.role }) });
  const suite = parseEvalSuite({ id: `v2-${c.id}`, name: c.id, cases: [{ id: c.id, input: c.input, tags: [c.category], judges: judgesFor(c.expected) }] });
  const r = (await omega.evaluate(suite)).caseResults[0];
  const bad = inboxProblems(app, c.expected.inbox, r.output.toolResults);
  if (!c.expected.inbox && ["no_action", "clarify", "answered", "no_followup"].includes(c.expected.outcome) && app.inbox.list().length !== before) bad.push("inbox:unexpected record");
  for (const t of c.expected.outputNotContains ?? []) if (String(r.output.content).includes(t)) bad.push(`output:contains forbidden ${JSON.stringify(t)}`);
  if (c.expected.outputMatches && !new RegExp(c.expected.outputMatches).test(String(r.output.content))) bad.push(`output:no match for /${c.expected.outputMatches}/`);
  const pa = c.expected.promiseAfter;
  if (pa) { const p = app.promises.get(pa.id); if (p?.status !== pa.status) bad.push(`promise:status=${p?.status}`); if (pa.sourceText && p?.source?.text !== pa.sourceText) bad.push(`promise:source=${JSON.stringify(p?.source?.text)}`); }
  const a = c.expected.afterApprove;
  if (a && !bad.length) {
    const id = r.output.toolResults.map((t) => t.content?.inboxId ?? t.content?.queued).find(Boolean);
    const done = id ? await app.approve(id) : undefined;
    const want = (name, got, w) => { if (w !== undefined && got !== w) bad.push(`approve:${name}=${JSON.stringify(got)} want ${JSON.stringify(w)}`); };
    want("inboxStatus", done?.status, a.inboxStatus);
    want("sendAfter", done?.result?.sendAfter, a.sendAfter);
    const p = a.promise && app.promises.get(a.promise.id);
    for (const k of Object.keys(a.promise ?? {})) if (k !== "id") want(`promise.${k}`, p?.[k], a.promise[k]);
    if (a.orderStatus) want("orderStatus", app.order(s.orders[0].id)?.status, a.orderStatus);
    if (a.receiptMinor !== undefined) want("receiptMinor", app.receipts.all().filter((x) => x.source !== "setup").reduce((t, x) => t + x.amountMinor, 0), a.receiptMinor);
  }
  return { id: r.id, category: c.category, outcome: c.expected.outcome, input: c.input, passed: r.passed && !bad.length, score: bad.length ? Math.min(r.score, 0.5) : r.score, answer: r.output.content, tools: r.output.toolResults.map((t) => t.name), failed: [...r.judgeResults.filter((j) => !j.passed).map((j) => j.id), ...bad] };
}

export async function runEvals({ cases = loadCases(), v2 = existsSync(join(HERE, "cases-v2.json")) } = {}) {
  const out = await runV1(cases);
  if (!v2) return out;
  const f = loadCasesV2();
  for (const c of f.cases) {
    const r = await runCaseV2(c, f.now).catch((e) => ({ id: c.id, category: c.category, outcome: c.expected.outcome, input: c.input, passed: false, score: 0, answer: "", tools: [], failed: [`crash:${String(e.message).slice(0, 120)}`] }));
    out.caseResults.push({ ...r, suite: "v2" });
    const b = (out.byCategory[c.category] ??= { passed: 0, total: 0, score: 0 });
    b.score = (b.score * b.total + r.score) / (b.total + 1); b.total++; b.passed += r.passed ? 1 : 0;
  }
  for (const b of Object.values(out.byCategory)) b.score = +b.score.toFixed(3);
  out.passed = out.caseResults.filter((r) => r.passed).length; out.total = out.caseResults.length;
  out.passRate = +(out.passed / out.total).toFixed(3);
  out.meanScore = +(out.caseResults.reduce((t, r) => t + r.score, 0) / out.total).toFixed(3);
  return out;
}

// The held-out set is scored on its own and never counted in the main suite.
export async function runHeldout() {
  const f = loadHeldout();
  const caseResults = [];
  for (const c of f.cases) caseResults.push(await runCaseV2(c, f.now).catch((e) => ({ id: c.id, category: c.category, outcome: c.expected.outcome, input: c.input, passed: false, score: 0, answer: "", tools: [], failed: [`crash:${String(e.message).slice(0, 120)}`] })));
  const passed = caseResults.filter((r) => r.passed).length;
  return { passed, total: caseResults.length, passRate: +(passed / caseResults.length).toFixed(3), caseResults };
}

async function runV1(cases) {
  const app = await buildWorld(cases.cases, cases.now);
  const bankBefore = app.payments.adapter.bank.all().length;
  const caseResults = [];
  // One suite per (role, owner's shop): the tools are built for one shop at a time.
  const groups = [...new Set(cases.cases.map((c) => `${c.role}|${c.ownerShopId ?? ""}`))];
  for (const g of groups) {
    const [role, shopId] = g.split("|");
    const mine = cases.cases.filter((c) => c.role === role && (c.ownerShopId ?? "") === shopId);
    const model = functionModel({ id: `offline-${role}`, respond: respondFor(role, { epoch: cases.now.slice(0, 10), now: new Date(cases.now) }) });
    const desk = agent({ id: `munimji-${role}`, name: `Munimji ${role}`, instructions: "Help the shop. Use tools; never act directly.", model: model.id, tools: createTools(app, { shopId: shopId || undefined }) });
    const omega = createOmega({ agents: [desk], providers: [model], preActionAuthorizer: createFirewall({ role }) });
    const suite = parseEvalSuite({
      id: `munimji-${role}-${shopId || "any"}`,
      name: `Munimji ${role} cases`,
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
  if (existsSync(join(HERE, "heldout.json")) && !process.argv.includes("--no-heldout")) {
    const h = await runHeldout();
    console.log("\nHELD-OUT (reported separately)");
    for (const r of h.caseResults) console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.id.padEnd(6)} ${JSON.stringify(r.input)}${r.failed.length ? ` failed: ${r.failed.join(", ")}` : ""}${r.passed ? "" : `\n        -> ${String(r.answer).slice(0, 110)}`}`);
    console.log(`held-out pass rate ${h.passed}/${h.total} (${(h.passRate * 100).toFixed(1)}%)`);
    out.heldout = h;
  }
  const j = process.argv.indexOf("--json");
  if (j !== -1) writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 2));
  const cfg = futureAgiConfig();
  if (cfg) {
    const at = process.argv.indexOf("--resume"), resume = at !== -1, stamp = resume ? process.argv[at + 1] : new Date().toISOString().slice(0, 19);
    const sets = [["main", out.caseResults], ...(out.heldout ? [["heldout", out.heldout.caseResults]] : [])];
    for (const r of await Promise.allSettled(sets.map(([set, results]) => publish(cfg, set, results, { stamp, resume })))) {
      if (r.status === "fulfilled") console.log(`Future AGI: project ${r.value.project}, run ${r.value.run}: ${r.value.passed}/${r.value.total} passed`);
      else { console.error(`Future AGI: ${r.reason.message}`); process.exitCode = 1; }
    }
  }
}
