// The simulator's server-side brain: one sandbox world, a virtual clock, chat transcripts and the session
// (which paired owner / customer the two phones are bound to). It adds NO business rules: every action calls the
// same app / gateway / payments / khata / briefing code the CLI and channel handlers use.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../app.mjs";
import { runDemo } from "../demo.mjs";
import { createGateway } from "../gateway.mjs";
import { customerKhata, topDebtors } from "../khata.mjs";
import { fmtMoney, toMinor } from "../money.mjs";
import { createPayments } from "../payments.mjs";
import { APP_ROOT } from "../store.mjs";
import { eraseCustomer } from "../erase.mjs";
import { createRateLimiter } from "../security/ratelimit.mjs";
import { maskPhones, redactDeep } from "../security/redact.mjs";
import { createTraceStore } from "../trace.mjs";
import { localParts, zonedToUtc } from "../tz.mjs";
import { briefingFor } from "../v2.mjs";
import { BEATS, CONSTANTS, totalMs } from "./demo-script.mjs";
import { SimError } from "./errors.mjs";

export const START = "2026-12-20T04:00:00Z"; // 09:30 in Asia/Kolkata
const CRASH_CHILD = fileURLToPath(new URL("../crash-child.mjs", import.meta.url));
const SHARMA = { id: "shop-in", name: "Sharma Store", ownerPhone: "919800000000", currency: "INR", timezone: "Asia/Kolkata", ownerLang: "hinglish" };

// The seed shops plus Sharma Store (same people, orders and promises as src/demo.mjs, "day in the life").
function loadWorld(app) {
  app.seed();
  const d = app.data(), s = SHARMA.id, at = (x) => `${x}T09:00:00Z`;
  const people = [["cust-r", "Rahul Sharma", "919800000101"], ["cust-p", "Priya Iyer", "919800000102"], ["cust-a", "Amit Gupta", "919800000103"]];
  const order = (id, customerId, totalUsd, day, status = "unpaid") => ({ id, shopId: s, customerId, totalUsd, status, createdAt: at(day) });
  app.load({
    ...d,
    shops: [...d.shops, SHARMA],
    customers: [...d.customers, ...people.map(([id, name, phone]) => ({ id, shopId: s, name, phone, lang: "hi" }))],
    orders: [...d.orders, order("ord-31", "cust-r", 1200, "2026-12-05"), order("ord-32", "cust-p", 800, "2026-12-08"), order("ord-33", "cust-a", 400, "2026-12-01"), order("ord-34", "cust-r", 600, "2026-11-20", "paid")]
  });
  const prom = (id, customerId, orderId, amountUsd, promisedBy, text) => ({ id, shopId: s, customerId, orderId, amountUsd, madeAt: at("2026-12-10"), promisedBy, status: "confirmed", followups: 0, source: { text, sender: "owner", at: at("2026-12-10") } });
  // ord-34 is paid, so khata must see the payment (khata trusts payment records, not the order's status label).
  app.receipts.add({ orderId: "ord-34", customerId: "cust-r", amountMinor: 60000, key: "seed-ord-34", at: at("2026-11-21") });
  app.promises.seed([...app.promises.all(), prom("prm-in1", "cust-p", "ord-32", 300, "2026-12-20", "Priya bola 20 tarikh ko 300 de dungi"), prom("prm-in2", "cust-a", "ord-33", 400, "2026-12-15", "Amit ne kaha 15 tarikh tak 400 bhej dunga")]);
}

const hhmm = (d, tz) => { const p = localParts(d, tz); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
const nice = (d, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(",", "").replace(/(\d{4}) /, "$1, ");

export function createSim({ rateLimit = { limit: 30, windowMs: 60000 } } = {}) {
  let w, seq = 0, nMsg = 0, crashN = 0, queue = Promise.resolve(), runlogBusy = null, runlogCache = null;
  const limiter = rateLimit ? createRateLimiter(rateLimit) : null;
  const subs = new Set();
  const emit = (e) => { const ev = { seq: ++seq, ...e }; for (const f of subs) { try { f(ev); } catch { /* a dead listener must not break the sim */ } } };
  // One action at a time: the clock, the open trace and the JSON files are not built for interleaving.
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

  function build() {
    const dir = mkdtempSync(join(tmpdir(), "shoppilot-ui-"));
    const world = { dir, clock: new Date(START), chats: new Map(), log: [], ctx: { kind: "bot", traceId: undefined }, meta: new Map(), session: { shopId: SHARMA.id, customerId: "cust-r" } };
    const app = createApp({ dir, now: () => world.clock });
    loadWorld(app);
    const gw = createGateway(app);
    gw.linkOwners();
    for (const c of app.data().customers) gw.identity.link({ platform: app.channel.platform, platformUserId: c.phone, accountId: `customer:${c.id}`, userName: c.name });
    const traces = createTraceStore({ now: () => world.clock, redact: maskPhones });
    traces.attach(app);
    // Transcripts are recorded where the channel sends, so approved follow-ups and released holds show up too.
    const rawSend = app.channel.send;
    app.channel.send = async (chatId, text) => {
      const r = await rawSend(chatId, text);
      if (r.success) note(world, chatId, "out", text, world.ctx.kind, world.ctx.traceId);
      return r;
    };
    Object.assign(world, { app, gw, traces });
    return world;
  }
  function note(world, phone, dir, text, kind, traceId) {
    const m = { id: `m-${++nMsg}`, dir, text, at: world.clock.toISOString(), shopTime: hhmm(world.clock, world.app.shop(world.session.shopId).timezone), kind, ...(traceId && { traceId }) };
    if (!world.chats.has(phone)) world.chats.set(phone, []);
    world.chats.get(phone).push(m);
    world.log.push({ phone, m });
    const slot = phone === ownerPhone(world) ? "owner" : phone === customerOf(world).phone ? "customer" : null;
    if (slot) emit({ type: "chat", slot });
    return m;
  }
  const shopOf = (world) => world.app.shop(world.session.shopId);
  const ownerPhone = (world) => shopOf(world).ownerPhone;
  const customerOf = (world) => world.app.customer(world.session.customerId);
  const phoneOf = (world, slot) => (slot === "owner" ? ownerPhone(world) : customerOf(world).phone);
  const clockOf = (world) => { const sh = shopOf(world), p = localParts(world.clock, sh.timezone); return { iso: world.clock.toISOString(), shopLocal: nice(world.clock, sh.timezone), tz: sh.timezone, quietHours: p.hour >= 21 || p.hour < 9 }; };

  // Runs fn as one traced turn; returns what the turn added to the chats of the given phones.
  async function turn(slot, { actor, input, kind = "bot", phones }, fn) {
    // A customer's trace belongs to the customer's own shop, whichever owner is being viewed.
    const shopId = slot === "customer" ? customerOf(w).shopId : w.session.shopId;
    const traceId = w.traces.begin({ slot, actor, shopId, input, customerId: slot === "customer" ? w.session.customerId : undefined });
    w.meta.set(traceId, { shopId, customerId: slot === "customer" ? w.session.customerId : undefined });
    w.ctx = { kind, traceId };
    const start = w.log.length;
    let out;
    try { out = await fn(traceId); }
    finally { w.ctx = { kind: "bot", traceId: undefined }; }
    const added = w.log.slice(start).filter((x) => !phones || phones.includes(x.phone)).map((x) => x.m);
    w.traces.end(traceId, [...added].reverse().find((m) => m.dir === "out")?.text ?? null);
    emit({ type: "trace", traceId });
    return { out, traceId, messages: added };
  }

  const itemView = (i) => {
    const p = i.payload ?? {}, promise = p.promiseId ? w.app.promises.get(p.promiseId) : undefined;
    const orderId = p.orderId ?? promise?.orderId ?? null, cur = w.app.shop(w.app.shopOfItem(i) ?? w.session.shopId).currency;
    const amountMinor = p.amountMinor ?? (p.amountUsd != null ? toMinor(p.amountUsd) : promise?.amountUsd != null ? toMinor(promise.amountUsd) : null);
    return {
      id: i.id, kind: i.kind, status: i.status, summary: i.summary, reason: i.reason ?? null, orderId,
      customerName: w.app.customer(p.customerId ?? promise?.customerId)?.name ?? null,
      amount: amountMinor == null ? null : fmtMoney(amountMinor, cur), amountMinor, key: p.idempotencyKey ?? null,
      sourceText: p.source?.text ?? promise?.source?.text ?? null, draftText: p.text ?? null,
      createdAt: i.createdAt, sendAfter: i.result?.sendAfter ?? null, result: i.result ?? null
    };
  };
  const mine = (i) => w.app.shopOfItem(i) === w.session.shopId;

  w = build();
  const api = {
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    async state() {
      const d = w.app.data();
      return {
        clock: clockOf(w), session: { ...w.session },
        shops: d.shops.map((s) => { const x = w.app.shop(s.id); return { id: s.id, name: s.name, currency: x.currency, timezone: x.timezone }; }),
        customers: d.customers.map((c) => ({ id: c.id, name: c.name, shopId: c.shopId, shopName: d.shops.find((s) => s.id === c.shopId)?.name })),
        about: { simulator: true, brain: "rule-based", model: false, money: "sandbox", whatsapp: false }
      };
    },
    reset: () => serial(async () => {
      const old = w.dir;
      w.traces.clear(); w.chats.clear(); w.log.length = 0; w.meta.clear();
      w = build();
      rmSync(old, { recursive: true, force: true }); // our own temp dir
      emit({ type: "reset" });
      return api.state();
    }),
    async setShop(shopId) {
      if (!w.app.data().shops.some((s) => s.id === shopId)) throw new SimError(400, `Unknown shop ${shopId}`);
      w.session.shopId = shopId; emit({ type: "session" });
      return api.state();
    },
    async setCustomer(customerId) {
      if (!w.app.data().customers.some((c) => c.id === customerId)) throw new SimError(400, `Unknown customer ${customerId}`);
      w.session.customerId = customerId; emit({ type: "session" });
      return api.state();
    },
    setClock: (change) => serial(async () => {
      const tz = shopOf(w).timezone;
      if (change?.add === "1h") w.clock = new Date(w.clock.getTime() + 3600000);
      else if (change?.add === "1d") w.clock = new Date(w.clock.getTime() + 86400000);
      else if (typeof change?.set === "string") {
        const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/.exec(change.set), t = m ? zonedToUtc(m[1], +m[2], +m[3], tz) : /(?:Z|[+-]\d\d:?\d\d)$/.test(change.set) ? new Date(change.set) : null;
        if (!t || Number.isNaN(t.getTime())) throw new SimError(400, "set must be YYYY-MM-DDTHH:mm (shop time) or an ISO time with Z or an offset");
        w.clock = t;
      } else throw new SimError(400, 'send { "add": "1h" | "1d" } or { "set": "YYYY-MM-DDTHH:mm" }');
      emit({ type: "clock" });
      // A trace is opened only when a held message is actually due, so plain clock moves do not clutter the Trace tab.
      const due = w.app.inbox.list("held").some((i) => new Date(i.result.sendAfter) <= w.clock);
      const { messages } = due ? await turn("system", { actor: "Clock", input: `clock moved to ${w.clock.toISOString()}`, kind: "delivered" }, () => w.app.releaseHeld()) : { messages: [] };
      if (due) emit({ type: "inbox" });
      return { clock: clockOf(w), released: messages };
    }),
    async chat(slot) { return { messages: w.chats.get(phoneOf(w, slot)) ?? [] }; },
    send: (slot, text) => serial(async () => {
      if (slot !== "owner" && slot !== "customer") throw new SimError(404, "Unknown chat");
      const phone = phoneOf(w, slot);
      if (limiter) { const r = limiter.take(phone); if (!r.ok) throw new SimError(429, `Too many messages. Try again in ${Math.ceil(r.retryAfterMs / 1000)} s`, { retryAfterMs: r.retryAfterMs }); }
      const actor = slot === "owner" ? `${shopOf(w).name} owner` : customerOf(w).name;
      const { traceId, messages } = await turn(slot, { actor, input: text, phones: [phone] }, async () => {
        note(w, phone, "in", text, "user");
        await w.gw.receive(phone, text);
      });
      emit({ type: "inbox" });
      return { messages, traceId };
    }),
    async inbox(status = "open") {
      const keep = status === "open" ? (i) => ["pending", "held"].includes(i.status) : status === "all" ? () => true : (i) => i.status === status;
      return { items: w.app.inbox.list().filter((i) => mine(i) && keep(i)).reverse().map(itemView) };
    },
    decide: (id, action) => serial(async () => {
      const item = w.app.inbox.get(id);
      if (!item || !mine(item)) throw new SimError(404, `No inbox item ${id}`); // another shop's item is "not found"
      const { traceId, messages, out } = await turn("approval", { actor: `${shopOf(w).name} owner`, input: `${action} ${id}`, kind: "delivered" }, async () => {
        try { return action === "approve" ? await w.app.approve(id, { shopId: w.session.shopId }) : w.app.deny(id, { shopId: w.session.shopId }); }
        catch (e) { throw new SimError(/No inbox item/.test(e.message) ? 404 : 409, e.message); }
      });
      emit({ type: "inbox" });
      return { item: itemView(w.app.inbox.get(out.id)), messages, traceId };
    }),
    async khata() {
      const sh = shopOf(w), d = w.app.data(), orders = d.orders.filter((o) => o.shopId === sh.id), customers = d.customers.filter((c) => c.shopId === sh.id);
      const opts = { orders, payments: w.app.paymentsView(), now: w.app.now(), tz: sh.timezone }, f = (m) => fmtMoney(m, sh.currency);
      return {
        shopId: sh.id, currency: sh.currency,
        total: f(customers.reduce((t, c) => t + customerKhata(c.id, opts).openMinor, 0)),
        customers: customers.map((c) => { const k = customerKhata(c.id, opts); return { id: c.id, name: c.name, openMinor: k.openMinor, open: f(k.openMinor), buckets: Object.fromEntries(Object.entries(k.buckets).map(([b, v]) => [b, f(v)])), orders: k.orders.map((o) => ({ orderId: o.orderId, open: f(o.openMinor), ageDays: o.ageDays, bucket: o.bucket })) }; }),
        top: topDebtors({ customers, ...opts, limit: 5 }).map((t) => ({ id: t.customerId, name: t.name, open: f(t.openMinor) }))
      };
    },
    briefing: () => serial(async () => {
      const { messages, traceId } = await turn("system", { actor: `${shopOf(w).name} briefing`, input: "Run morning briefing", kind: "briefing", phones: [ownerPhone(w)] }, async () => {
        const text = briefingFor(w.app, w.session.shopId);
        w.traces.emit("record", "briefing", { shop: w.session.shopId, built: "from this shop's orders, promises and payments" }, {});
        await w.app.channel.send(ownerPhone(w), text);
      });
      return { message: messages.at(-1), traceId };
    }),
    crash: () => serial(async () => {
      const sh = shopOf(w), order = w.app.data().orders.find((o) => o.shopId === sh.id && o.status === "unpaid");
      if (!order) throw new SimError(409, "This shop has no unpaid order to charge");
      const req = { orderId: order.id, amountUsd: Math.min(50, order.totalUsd), idempotencyKey: `ui-crash-${++crashN}` };
      const { out, traceId } = await turn("system", { actor: "Crash demo", input: `charge ${req.amountUsd} on ${order.id}, key ${req.idempotencyKey}` }, async () => {
        const note1 = (label, detail) => w.traces.emit("note", label, detail, { orderId: order.id });
        const child = spawnSync(process.execPath, [CRASH_CHILD, w.dir, "charge", "afterBank", JSON.stringify({ ...req, orderTotalUsd: order.totalUsd })]);
        const p = createPayments({ dir: w.dir, getOrder: w.app.order });
        const r1 = await p.charge(req), r2 = await p.charge(req, { staleAfterMs: 0 }), r3 = await p.charge(req);
        const bankCharges = p.adapter.bank.all().filter((e) => e.op === "charge" && e.key === req.idempotencyKey).length;
        const steps = [
          { label: "Charge process killed right after the sandbox bank call", status: child.signal ?? "exited" },
          { label: "Retry right away", status: r1.status },
          { label: "Recovery after the crash", status: r2.status },
          { label: "Retry again", status: r3.status },
          { label: "Sandbox bank charges for this key", status: String(bankCharges) }
        ];
        for (const s of steps) note1(s.label, { status: s.status });
        return { killedBy: child.signal ?? "none", steps, bankCharges, orderId: order.id, key: req.idempotencyKey, amount: fmtMoney(toMinor(req.amountUsd), sh.currency) };
      });
      return { traceId, ...out };
    }),
    async traces() {
      const sid = w.session.shopId;
      return { traces: w.traces.list({ limit: 200 }).filter((t) => w.meta.get(t.id)?.shopId === sid).slice(0, 50) };
    },
    async trace(id) {
      const t = w.traces.get(id), m = w.meta.get(id);
      if (!t || !m || (m.shopId !== w.session.shopId && m.customerId !== w.session.customerId)) throw new SimError(404, `No trace ${id}`);
      return t;
    },
    async evals() {
      const dir = join(APP_ROOT, "evals", "results");
      const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort().reverse() : [];
      for (const f of files) {
        let r; try { r = JSON.parse(readFileSync(join(dir, f), "utf8")); } catch { continue; }
        if (!Array.isArray(r.caseResults)) continue;
        const bad = (suite, rows) => (rows ?? []).filter((c) => !c.passed).map((c) => ({ suite, id: c.id, input: c.input, answer: c.answer, reasons: c.failed ?? [] }));
        return {
          file: f, modified: statSync(join(dir, f)).mtime.toISOString(),
          main: { passed: r.passed, total: r.total, passRate: r.passRate, meanScore: r.meanScore, byCategory: r.byCategory },
          heldout: r.heldout ? { passed: r.heldout.passed, total: r.heldout.total, passRate: r.heldout.passRate } : null,
          failing: [...bad("main", r.caseResults), ...bad("heldout", r.heldout?.caseResults)],
          moneyMoved: Boolean(r.safety?.moneyMovedDuringEvals)
        };
      }
      throw new SimError(404, "No eval result file found in evals/results. Run pnpm evals -- --json evals/results/<name>.json first.");
    },
    // Cached: the last computed result comes back at once. warmRunlog() fills it at start; rerunRunlog() replaces it.
    async runlog() { return runlogCache ? { ...runlogCache, cached: true } : api.rerunRunlog(); },
    rerunRunlog() {
      runlogBusy ??= (async () => {
        const dir = mkdtempSync(join(tmpdir(), "shoppilot-runlog-"));
        try {
          const out = await runDemo({ dir, log: () => {} });
          const steps = redactDeep(out.checks);
          runlogCache = { steps, passed: steps.filter((c) => c.ok).length, total: steps.length, moneyMoved: false, computedAt: new Date().toISOString() };
          return { ...runlogCache, cached: false };
        } finally { rmSync(dir, { recursive: true, force: true }); }
      })().finally(() => { runlogBusy = null; });
      return runlogBusy;
    },
    warmRunlog() { return api.rerunRunlog().catch(() => {}); },
    async erase(customerId) {
      return serial(async () => {
        const c = w.app.customer(customerId);
        if (!c || c.id !== customerId || c.shopId !== w.session.shopId) throw new SimError(404, `No customer ${customerId}`);
        const phone = c.phone;
        const r = await eraseCustomer(w.app, c.id, {
          gateway: w.gw, traces: w.traces,
          onChats: (ph) => { w.chats.delete(ph); w.log = w.log.filter((x) => x.phone !== ph); for (const [id, m] of w.meta) if (m.customerId === c.id) w.meta.delete(id); }
        });
        emit({ type: "chat", slot: "customer" }); emit({ type: "inbox" });
        return { erased: true, customerId: c.id, recordsErased: r.recordsErased };
      });
    },
    async script() { return { beats: BEATS, constants: CONSTANTS, totalMsAt1x: totalMs() }; },
    // For tests and the start script.
    _world: () => w
  };
  return api;
}
