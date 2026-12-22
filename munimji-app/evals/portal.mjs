// Shows an eval run in Future AGI (only when the keys are set): one span per case, then a Future AGI eval task over those spans.
// Our judges decide pass or fail. The platform's own `accuracy` template compares that verdict with "pass", so no model runs.
import { randomBytes } from "node:crypto";
import { otlpSpan, sendSpans } from "../src/futureagi.mjs";
import { maskPhones, redactDeep } from "../src/security/redact.mjs";

const EVAL = "munimji_case_passed";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function caseSpans(results, { run, set, content = true }) {
  const now = Date.now();
  return results.map((r) => otlpSpan({
    traceId: randomBytes(16).toString("hex"), name: r.id, start: now,
    attributes: {
      "fi.span.kind": "AGENT", "session.id": run, "eval.set": set, "eval.case": r.id, "eval.category": r.category, "eval.expected_outcome": r.outcome,
      "eval.verdict": r.passed ? "pass" : "fail", "eval.want": "pass", "eval.score": r.score, "eval.tools_called": r.tools.join(", "), "eval.failed_checks": r.failed.join("; "),
      ...(content && redactDeep({ "input.value": r.input, "output.value": String(r.answer) }, maskPhones))
    }
  }));
}

// resume: the time stamp of an earlier run. Its spans are already in the portal, so only the missing scores are requested.
export async function publish(cfg, set, results, { stamp, resume = false }) {
  const project = `${cfg.project}-evals-${set}`, run = `${set}-${stamp}`;
  const api = async (method, path, body, tries = 5) => {
    const res = await fetch(cfg.baseUrl + path, { method, headers: cfg.headers, signal: AbortSignal.timeout(30_000), ...(body && { body: JSON.stringify(body) }) });
    const text = await res.text();
    if (res.status === 429 && tries > 1) { await sleep(15_000); return api(method, path, body, tries - 1); } // 100 requests a minute; a 429 did nothing, so repeating is safe
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const until = async (what, fn) => { for (let i = 0; i < 30; i++) { const v = await fn(); if (v) return v; await sleep(5000); } throw new Error(`timed out waiting for ${what}`); };

  if (!resume) await sendSpans(cfg, project, caseSpans(results, { run, set, content: cfg.content }));
  const id = await until("the project", async () => (await api("GET", "/tracer/project/")).result.projects.find((p) => p.name === project)?.id);
  const mine = async () => (await api("GET", `/tracer/observation-span/list_spans_observe/?project_id=${id}&page_size=500`)).result.table.filter((s) => s["session.id"] === run);
  await until("the spans", async () => (await mine()).length === results.length);

  const configs = (await api("GET", `/tracer/custom-eval-config/?project_id=${id}&limit=100`)).results ?? [];
  let config = configs.find((c) => c.name === EVAL && c.project === id)?.id;
  if (!config) {
    const template = (await api("POST", "/model-hub/eval-templates/list/", { page: 0, page_size: 50, search: "accuracy" })).result.items.find((t) => t.name === "accuracy" && t.owner === "system");
    if (!template) throw new Error("system eval template `accuracy` not found");
    const made = await api("POST", "/tracer/custom-eval-config/", { eval_template: template.id, project: id, name: EVAL, mapping: { output: "eval.verdict", expected: "eval.want" } });
    config = made.id ?? made.result?.id;
  }
  // The span list shows a score as a percentage under the config id; a failed eval is an object instead of a number.
  // A task reports "completed" even when evals failed ("Please retry"), so rerun the unscored cases until none is left.
  // The platform allows 300 evals an hour; past that every eval fails the same way, so two rounds without progress end the run.
  const where = (column_id, filter_op, filter_value) => ({ column_id, filter_config: { filter_type: "text", filter_op, filter_value, col_type: "SPAN_ATTRIBUTE" } });
  let scored = await mine(), left, before = Infinity, stuck = 0;
  for (let round = 0; ; round++) {
    left = scored.filter((s) => typeof s[config] !== "number").map((s) => s["eval.case"]);
    stuck = left.length < before ? 0 : stuck + 1;
    if (!left.length || stuck === 2) break;
    before = left.length;
    const filters = { project_id: id, span_attributes_filters: [where("session.id", "equals", run), ...(round ? [where("eval.case", "in", left)] : [])] };
    const task = (await api("POST", "/tracer/eval-task/", { project: id, name: round ? `${run} retry ${round}` : run, evals: [config], row_type: "spans", run_type: "historical", sampling_rate: 100, spans_limit: 1000, filters })).result.id;
    await until("the eval task", async () => ["completed", "failed"].includes((await api("GET", `/tracer/eval-task/${task}/`)).status));
    await sleep(3000 + round * 5000); // scores show up shortly after the task ends
    scored = await mine();
  }
  if (left.length) throw new Error(`${project}: the platform could not score ${left.length} of ${results.length} cases (limit: 300 evals an hour). Wait for the hour to pass, then: pnpm evals --resume ${stamp}`);
  const wrong = results.filter((r) => scored.find((s) => s["eval.case"] === r.id)?.[config] !== (r.passed ? 100 : 0)).map((r) => r.id);
  if (wrong.length) throw new Error(`portal score differs from ours for ${wrong.join(", ")}`);
  return { project, run, passed: scored.filter((s) => s[config] === 100).length, total: scored.length };
}
