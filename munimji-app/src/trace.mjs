// Local trace: an in-memory record of what one chat turn did (intent, tool calls, guard decisions, records read).
// Observation only. Nothing the money guard decides reads it, and emit() never throws.
export const REF_KEYS = ["orderId", "customerId", "promiseId", "inboxId", "receiptKey"];
const TYPES = new Set(["intent", "tool", "guard", "record", "note"]);
const ID_PREFIX = new Map([["ord", "orderId"], ["cust", "customerId"], ["prm", "promiseId"], ["inb", "inboxId"]]);
const RECORD_TOOLS = new Set(["lookup_order", "lookup_promise", "khata_balance", "show_proof"]);
const MAX_TEXT = 200;
const KEEP = 500; // shortcut: keeps the newest 500 traces per world, upgrade with a per-session cap if a sim runs longer

const cut = (v) => (typeof v === "string" ? v.slice(0, MAX_TEXT) : v);
const refsOf = (refs) => {
  const out = {};
  if (refs && typeof refs === "object") for (const k of REF_KEYS) if (typeof refs[k] === "string") out[k] = cut(refs[k]);
  return out;
};

// exporting: only set when tracing (Future AGI or TrajectDB) is on. Adds "firewall" events and wall-clock times (startMs, ms, endMs) for the exported spans.
export function createTraceStore({ now = () => new Date(), redact = (s) => s, exporting = false } = {}) {
  const red = typeof redact === "function" ? redact : (s) => s;
  const traces = new Map(); // id -> live trace, insertion order = oldest first
  let n = 0;
  let open = null; // at most one trace is open; events go to it
  // Stored text: redacted first, then cut, so a masked value is never half-kept.
  const clean = (v) => (typeof v === "string" ? cut(red(v)) : v);
  const sv = (v) => (v == null ? null : clean(String(v)));
  const text = (v) => {
    try { return clean(typeof v === "string" ? v : JSON.stringify(v) ?? String(v)); } catch { return ""; }
  };
  // Copies one level deep: primitives as they are, nested values as text, so no live object is kept.
  const plain = (v) => {
    if (v === null || typeof v !== "object") return clean(v);
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = v[k] !== null && typeof v[k] === "object" ? text(v[k]) : clean(v[k]);
    return out;
  };
  const copyDetail = (d) => {
    const out = {};
    if (d && typeof d === "object") for (const k of Object.keys(d)) if (d[k] !== undefined) out[k] = d[k] !== null && typeof d[k] === "object" ? plain(d[k]) : clean(d[k]);
    return out;
  };
  const snap = (t) => ({ ...t, events: t.events.map((e) => ({ ...e, detail: { ...e.detail }, refs: { ...e.refs } })) });
  // Returns a handle whose update() fills in detail and refs later (the tool event opens at call start, its outcome comes at return).
  const emit = (type, label, detail, refs) => {
    try {
      if (!open || !(TYPES.has(type) || (exporting && type === "firewall"))) return undefined;
      const ev = { seq: open.events.length + 1, type, label: sv(label) ?? "", detail: copyDetail(detail), refs: refsOf(refs), ...(exporting && { ms: Date.now() }) };
      open.events.push(ev);
      return {
        update(d, r) {
          try { Object.assign(ev.detail, copyDetail(d)); Object.assign(ev.refs, refsOf(r)); if (exporting) ev.endMs = Date.now(); } catch { /* observation only */ }
        }
      };
    } catch { return undefined; /* observation only: a bad event is dropped */ }
  };
  const end = (id, reply) => {
    const t = traces.get(id);
    if (!t) return undefined;
    t.reply = sv(reply);
    if (open === t) open = null;
    return snap(t);
  };
  return {
    begin({ slot, actor, shopId, input, customerId } = {}) {
      if (open) end(open.id, null); // one trace at a time: close the previous one first
      const id = `tr-${++n}`;
      open = { id, at: now().toISOString(), slot: sv(slot), actor: sv(actor), shopId: sv(shopId), customerId: sv(customerId), input: sv(input), reply: null, events: [], ...(exporting && { startMs: Date.now() }) };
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
    // Deletes every trace that began for this customer or has an event referring to them. Returns how many were deleted.
    // terms: extra strings (the customer's name and phone) that also mark a trace as theirs, e.g. an owner asking "proof Rahul".
    purgeCustomer(customerId, { terms = [] } = {}) {
      if (typeof customerId !== "string" || customerId === "") return 0;
      const needles = terms.filter((x) => typeof x === "string" && x.length >= 3).map((x) => x.toLowerCase());
      let count = 0;
      for (const [id, t] of traces) {
        if (t.customerId === customerId || t.events.some((e) => e.refs.customerId === customerId) || (needles.length && needles.some((n) => JSON.stringify(t).toLowerCase().includes(n)))) {
          traces.delete(id);
          if (open === t) open = null;
          count++;
        }
      }
      return count;
    },
    // Empties the store. The id counter keeps going, so ids are never reused.
    clear() {
      traces.clear();
      open = null;
    },
    attach(app) {
      app.trace = { emit };
      return app;
    }
  };
}

const outcome = (out) => {
  if (typeof out === "string") return out;
  if (out && typeof out.error === "string") return `error: ${out.error}`;
  if (out && typeof out.text === "string") return out.text;
  try { return JSON.stringify(out) ?? String(out); } catch { return ""; }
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

// Wraps each tool's execute: the result (or error) passes through unchanged. The "tool" event opens when the call starts,
// so guard events the call triggers come after it; its outcome and the "record" event (source reads) come when it returns.
export function traceTools(app, tools) {
  return tools.map((t) => {
    const run = t.execute;
    const finish = (h, args, out, err) => {
      try {
        const refs = refsFrom(args, out, out?.promise, out?.order);
        h?.update({ outcome: err !== null ? `threw: ${err}` : outcome(out) }, refs);
        if (err === null && RECORD_TOOLS.has(t.name) && out && typeof out === "object" && !out.error) app.trace?.emit("record", t.name, { outcome: outcome(out) }, refs);
      } catch { /* observation only */ }
    };
    return {
      ...t,
      execute(...args) {
        let h;
        try { h = app.trace?.emit("tool", t.name, { args: args[0], outcome: "" }, refsFrom(args[0])); } catch { h = undefined; }
        let out;
        try {
          out = run.apply(this, args);
        } catch (e) {
          finish(h, args[0], undefined, String(e?.message ?? e));
          throw e;
        }
        if (out && typeof out.then === "function") {
          return out.then((r) => { finish(h, args[0], r, null); return r; }, (e) => { finish(h, args[0], undefined, String(e?.message ?? e)); throw e; });
        }
        finish(h, args[0], out, null);
        return out;
      }
    };
  });
}
