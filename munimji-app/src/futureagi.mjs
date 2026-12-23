// Optional tracing to Future AGI (needs FI_API_KEY and FI_SECRET_KEY) and to a local TrajectDB (needs TRAJECTDB_URL). Each is off unless set;
// with both off there is no trace store and no request.
// It exports our own trace (trace.mjs), whose text is phone-masked, as OTLP/HTTP JSON. One trace per message, nightly check or approval:
//   root (agent) -> brain proposal (chain) -> firewall (guardrail) -> tool -> guard / approval decision (guardrail)
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { maskPhones } from "./security/redact.mjs";
import { createTraceStore } from "./trace.mjs";
import { captureContent, settings } from "./trajectdb.mjs";

// Omega exports every run by itself once the keys are in the environment, with phone numbers unmasked. Ours replaces it.
process.env.OMEGA_FI_TRACING = "off";

let config = null, db = null; // Future AGI and TrajectDB, set by startTracing()
const sending = new Set(); // TrajectDB exports still on their way
const current = new AsyncLocalStorage(); // the trace of the turn this code runs in, so concurrent messages never mix

// The keys come from the shell or shoppilot/.env (only FI_* is read here). An empty shell value wins, which turns tracing off.
export function futureAgiConfig(env, file) {
  const get = settings(env, file);
  const apiKey = get("FI_API_KEY")?.trim(), secretKey = get("FI_SECRET_KEY")?.trim();
  if (!apiKey || !secretKey) return null;
  return {
    baseUrl: (get("FI_BASE_URL") || "https://api.futureagi.com").replace(/\/+$/, ""),
    headers: { "content-type": "application/json", "X-Api-Key": apiKey, "X-Secret-Key": secretKey },
    content: captureContent(get),
    project: get("FI_PROJECT_NAME") || "munimji"
  };
}

// Called by the entry points (CLI, simulator) only, so tests and imports never trace.
export function startTracing(cfg, trajectDb = null) { config = cfg; db = trajectDb; return tracingOn(); }
export const tracingOn = () => config !== null || db !== null;
export const trajectDb = () => db;
export const tracesSent = () => Promise.allSettled([...sending]); // erasure waits for this, so a late export cannot bring a trace back
export const liveTrace = () => (tracingOn() ? { emit: (...a) => current.getStore()?.emit(...a), export: true } : undefined);

// Runs fn as one exported turn. No tracing, the simulator (it exports its own turns) or a turn already open: just fn().
export function traced(app, meta, fn) {
  if (!tracingOn() || !app.trace?.export || current.getStore()) return fn();
  const store = createTraceStore({ now: app.now, redact: maskPhones, exporting: true });
  const id = store.begin(meta);
  const done = (r) => { exportTrace(store.end(id, typeof r === "string" ? r : r?.status ?? null)); return r; };
  const fail = (e) => { store.emit("note", "error", { error: String(e?.message ?? e) }); done("error"); throw e; };
  let out;
  try { out = current.run(store, fn); } catch (e) { return fail(e); }
  return typeof out?.then === "function" ? out.then(done, fail) : done(out);
}

const hex = (n) => randomBytes(n).toString("hex");
const nano = (ms) => `${Math.round(ms)}000000`;
const attrs = (o) => Object.entries(o).filter(([, v]) => v != null).map(([key, v]) => ({ key, value: typeof v === "number" ? { doubleValue: v } : { stringValue: typeof v === "string" ? v : JSON.stringify(v) } }));
export const otlpSpan = ({ traceId, spanId = hex(8), parentSpanId, name, start, end = start, error, attributes }) => ({
  traceId, spanId, ...(parentSpanId && { parentSpanId }), name, kind: 1, startTimeUnixNano: nano(start), endTimeUnixNano: nano(end),
  attributes: attrs(attributes), status: error ? { code: 2, message: String(error) } : { code: 1 }
});

// A finished local trace -> OTLP spans. A refusal is the guard working, so it is an attribute, not a span error.
export function toSpans(t, { content = true, end = Date.now() } = {}) {
  const traceId = hex(16), root = hex(8), session = `${t.shopId ?? "shop"}:${t.customerId ?? t.slot}`;
  const io = (input, output) => (content ? { "input.value": input, "output.value": output } : {});
  const span = (e, name, kind, extra) => otlpSpan({
    traceId, parentSpanId: root, name, start: e.ms, end: e.endMs,
    attributes: { "fi.span.kind": kind, "session.id": session, ...Object.fromEntries(Object.entries(e.refs).map(([k, v]) => [`munimji.${k}`, v])), ...extra }
  });
  const calls = t.events.filter((e) => e.type === "firewall");
  const proposal = (e, tool, args) => span(e, "brain proposal", "CHAIN", { "munimji.proposed": tool, "munimji.rule": e.type === "intent" ? e.label : undefined, ...io(t.input, { proposes: tool, args }) });
  const seenIntent = t.events.some((e) => e.type === "intent");
  const kids = t.events.flatMap((e) => {
    const d = e.detail, decision = { "munimji.decision": d.decision, "munimji.reason": content ? d.reason : undefined };
    if (e.type === "intent") return [proposal(e, d.planned, calls[0]?.detail.args)];
    if (e.type === "firewall") return [...(seenIntent && e === calls[0] ? [] : [proposal(e, e.label, d.args)]), span(e, `firewall: ${e.label}`, "GUARDRAIL", { ...decision, ...io(d.args, { decision: d.decision, reason: d.reason }) })];
    if (e.type === "tool") return [span(e, `tool: ${e.label}`, "TOOL", { "tool.name": e.label, ...io(d.args, d.outcome) })];
    if (e.type === "guard") return [span(e, `${["approve", "deny"].includes(e.label) ? "approval" : "guard"}: ${e.label}`, "GUARDRAIL", { ...decision, ...io(e.refs, { decision: d.decision, reason: d.reason }) })];
    return [span(e, `${e.type}: ${e.label}`, "CHAIN", io(undefined, d))];
  });
  // Unique start times: steps often share a millisecond, and a store can only sort them by time.
  kids.forEach((s, i) => { for (const k of ["startTimeUnixNano", "endTimeUnixNano"]) s[k] = s[k].slice(0, -6) + String(i + 1).padStart(6, "0"); });
  const name = { approval: "owner decision", system: "system" }[t.slot] ?? `${t.slot} message`;
  return [otlpSpan({ traceId, spanId: root, name, start: t.startMs, end, attributes: { "fi.span.kind": "AGENT", "session.id": session, "munimji.role": t.slot, ...io(t.input, t.reply) } }), ...kids];
}

// Fire and forget: a failed export is one line on stderr and never touches the shop's turn.
export function exportTrace(t) {
  if (!tracingOn() || !t) return;
  const send = (name, cfg, spans) => sendSpans(cfg, cfg.project, spans).catch((e) => console.error(`${name} tracing: ${e.message}`));
  try {
    const spans = toSpans(t, config ?? db);
    if (config) void send("Future AGI", config, spans);
    if (db) { const p = send("TrajectDB", db, spans).finally(() => sending.delete(p)); sending.add(p); }
  } catch (e) { console.error(`Tracing: ${e.message}`); }
}

export async function sendSpans(cfg, project, spans) {
  const res = await fetch(`${cfg.baseUrl}${cfg.path ?? "/tracer/v1/traces"}`, {
    method: "POST", headers: cfg.headers, redirect: cfg.redirect ?? "follow", signal: AbortSignal.timeout(cfg.timeoutMs ?? 15_000),
    body: JSON.stringify({ resourceSpans: [{ resource: { attributes: attrs({ project_name: project, project_type: "observe", "service.name": project }) }, scopeSpans: [{ scope: { name: "munimji" }, spans }] }] })
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rejected = Number(body && JSON.parse(body).partialSuccess?.rejectedSpans);
  if (rejected) throw new Error(`${rejected} spans rejected`);
}
