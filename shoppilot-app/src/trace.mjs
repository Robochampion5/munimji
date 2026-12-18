// Local trace: an in-memory record of what one chat turn did (intent, tool calls, guard decisions, records read).
// Observation only. Nothing the money guard decides reads it, and emit() never throws.
export const REF_KEYS = ["orderId", "customerId", "promiseId", "inboxId", "receiptKey"];
const TYPES = new Set(["intent", "tool", "guard", "record", "note"]);
const ID_PREFIX = new Map([["ord", "orderId"], ["cust", "customerId"], ["prm", "promiseId"], ["inb", "inboxId"]]);
const RECORD_TOOLS = new Set(["lookup_order", "lookup_promise", "khata_balance", "show_proof"]);
const MAX_TEXT = 200;
const KEEP = 500; // shortcut: keeps the newest 500 traces per world, upgrade with a per-session cap if a sim runs longer

const cut = (v) => (typeof v === "string" ? v.slice(0, MAX_TEXT) : v);
const str = (v) => (v == null ? null : cut(String(v)));
const text = (v) => {
  try { return cut(typeof v === "string" ? v : JSON.stringify(v) ?? String(v)); } catch { return ""; }
};
// Copies one level deep: primitives as they are, nested values as truncated text, so no live object is kept.
function plain(v) {
  if (v === null || typeof v !== "object") return cut(v);
  const out = {};
  for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = v[k] !== null && typeof v[k] === "object" ? text(v[k]) : cut(v[k]);
  return out;
}
const copyDetail = (d) => {
  const out = {};
  if (d && typeof d === "object") for (const k of Object.keys(d)) if (d[k] !== undefined) out[k] = d[k] !== null && typeof d[k] === "object" ? plain(d[k]) : cut(d[k]);
  return out;
};
const refsOf = (refs) => {
  const out = {};
  if (refs && typeof refs === "object") for (const k of REF_KEYS) if (typeof refs[k] === "string") out[k] = cut(refs[k]);
  return out;
};

export function createTraceStore({ now = () => new Date() } = {}) {
  const traces = new Map(); // id -> live trace, insertion order = oldest first
  let n = 0;
  let open = null; // at most one trace is open; events go to it
  const snap = (t) => ({ ...t, events: t.events.map((e) => ({ ...e, detail: { ...e.detail }, refs: { ...e.refs } })) });
  const emit = (type, label, detail, refs) => {
    try {
      if (!open || !TYPES.has(type)) return;
      open.events.push({ seq: open.events.length + 1, type, label: str(label) ?? "", detail: copyDetail(detail), refs: refsOf(refs) });
    } catch { /* observation only: a bad event is dropped */ }
  };
  const end = (id, reply) => {
    const t = traces.get(id);
    if (!t) return undefined;
    t.reply = str(reply);
    if (open === t) open = null;
    return snap(t);
  };
  return {
    begin({ slot, actor, shopId, input } = {}) {
      if (open) end(open.id, null); // one trace at a time: close the previous one first
      const id = `tr-${++n}`;
      open = { id, at: now().toISOString(), slot: str(slot), actor: str(actor), shopId: str(shopId), input: str(input), reply: null, events: [] };
      traces.set(id, open);
      if (traces.size > KEEP) traces.delete(traces.keys().next().value);
      return id;
    },
    emit,
    end,
    get: (id) => (traces.has(id) ? snap(traces.get(id)) : undefined),
    list({ limit = 50, shopId } = {}) {
      const count = Number.isInteger(limit) && limit >= 0 ? limit : 50;
      return [...traces.values()].reverse().filter((t) => shopId === undefined || t.shopId === shopId).slice(0, count).map(snap);
    },
    attach(app) {
      app.trace = { emit };
      return app;
    }
  };
}

const outcome = (out) => {
  if (typeof out === "string") return cut(out);
  if (out && typeof out.error === "string") return cut(`error: ${out.error}`);
  if (out && typeof out.text === "string") return cut(out.text);
  return text(out);
};
// Ids from the input and the result: explicit ref keys first, then an id's prefix (ord-, cust-, prm-, inb-).
function refsFrom(...objs) {
  const refs = {};
  for (const o of objs) {
    if (!o || typeof o !== "object") continue;
    for (const k of REF_KEYS) if (refs[k] === undefined && typeof o[k] === "string") refs[k] = o[k];
    const key = typeof o.id === "string" ? ID_PREFIX.get(o.id.split("-")[0]) : undefined;
    if (key && refs[key] === undefined) refs[key] = o.id;
  }
  return refs;
}

// Wraps each tool's execute: the result (or error) passes through unchanged; the trace gets a "tool" event and, for source reads, a "record".
export function traceTools(app, tools) {
  const report = (t, args, out, threw) => {
    try {
      const refs = refsFrom(args, out, out?.promise, out?.order);
      app.trace?.emit("tool", t.name, { args, outcome: threw ? `threw: ${threw}` : outcome(out) }, refs);
      if (!threw && RECORD_TOOLS.has(t.name) && out && typeof out === "object" && !out.error) app.trace?.emit("record", t.name, { outcome: outcome(out) }, refs);
    } catch { /* observation only */ }
  };
  return tools.map((t) => {
    const run = t.execute;
    return {
      ...t,
      execute(...args) {
        let out;
        try {
          out = run.apply(this, args);
        } catch (e) {
          report(t, args[0], undefined, String(e?.message ?? e));
          throw e;
        }
        if (out && typeof out.then === "function") {
          return out.then((r) => { report(t, args[0], r); return r; }, (e) => { report(t, args[0], undefined, String(e?.message ?? e)); throw e; });
        }
        report(t, args[0], out);
        return out;
      }
    };
  });
}
