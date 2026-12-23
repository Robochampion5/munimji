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
import { exportTrace, tracingOn } from "../futureagi.mjs";
import { localParts, zonedToUtc } from "../tz.mjs";
import { briefingFor } from "../v2.mjs";
import { buildBriefing } from "../briefing.mjs";
import { detectLang } from "../lang/index.mjs";
import { resolveCustomer } from "../people.mjs";
import { findProof } from "../proof.mjs";
import { BEATS, TOUR_BEATS, CONSTANTS, totalMs } from "./demo-script.mjs";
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

// ---------- Friendly chat replies (presentation only) ----------
// A short, natural sentence per outcome, in the language of the message it answers. Built from the structured outcome
// (inbox items created by the turn, tool calls, guard decisions) and the stored records, never from ids. Unmapped outcomes
// return undefined and the page shows the raw reply. The raw text is never changed.
const dayOf = (v, tz) => (v ? new Intl.DateTimeFormat("en-GB", { timeZone: /^\d{4}-\d{2}-\d{2}$/.test(v) ? "UTC" : tz, day: "numeric", month: "short" }).format(new Date(v)) : "");
const first = (n) => (n ? String(n).split(/\s+/)[0] : n);
const num = (s) => { try { return JSON.parse(s); } catch { return undefined; } };

export function friendlyReply({ app, trace: t, created = [], raw = "" }) {
  const events = t.events ?? [], ev = (type) => events.find((e) => e.type === type);
  const shop = app.shop(t.shopId);
  if (!shop) return undefined;
  const cur = shop.currency, tz = shop.timezone;
  const briefing = t.slot === "system" && /briefing$/.test(t.actor ?? "");
  const hi = briefing ? shop.ownerLang === "hinglish" : detectLang(t.input ?? "") === "hi";
  const L = (en, h) => (hi ? h : en);
  const money = (major) => fmtMoney(toMinor(major), cur);
  const minor = (m) => fmtMoney(m, cur);
  const intent = ev("intent"), tool = ev("tool"), planned = intent?.detail?.planned, label = intent?.label ?? "";
  const shopId = shop.id, customers = app.data().customers.filter((c) => c.shopId === shopId);
  const nameOf = (id) => first(app.customer(id)?.name);
  const item = created.at(-1);

  if (briefing) {
    const d = app.data(), inShop = (r) => r.shopId === shopId;
    const b = buildBriefing({ shop, customers: d.customers.filter(inShop), orders: d.orders.filter(inShop), promises: app.promises.all().filter(inShop), payments: app.paymentsView(), pendingApprovals: app.inbox.list("pending").length, now: app.now(), lang: hi ? "hi" : "en" });
    const names = (l) => l.map((i) => `${first(i.name)} ${minor(i.amountMinor)}`).join(", ");
    const sumOf = (l) => minor(l.reduce((x, i) => x + i.amountMinor, 0));
    const parts = [
      b.dueToday.length ? L(`Due today: ${names(b.dueToday)}.`, `Aaj aane hain: ${names(b.dueToday)}.`) : L("Nothing is due today.", "Aaj kuch due nahi hai."),
      b.overdue.length ? L(`Overdue: ${names(b.overdue)}${b.overdue.length > 1 ? ` (${sumOf(b.overdue)} in all)` : ""}.`, `Overdue: ${names(b.overdue)}${b.overdue.length > 1 ? ` (kul ${sumOf(b.overdue)})` : ""}.`) : L("Nothing is overdue.", "Kuch overdue nahi hai."),
      b.pendingApprovals ? L(`${b.pendingApprovals} item${b.pendingApprovals > 1 ? "s are" : " is"} waiting for your approval.`, `${b.pendingApprovals} cheezein aapki manzoori ka intezaar kar rahi hain.`) : L("Nothing is waiting for approval.", "Manzoori ke liye kuch pending nahi hai."),
      L(`Expected this week: ${minor(b.expectedWeekMinor)}.`, `Is hafte ${minor(b.expectedWeekMinor)} aane ki ummeed hai.`)
    ];
    return `${L("Good morning!", "Namaste!")} ${parts.join(" ")}`;
  }

  // The turn queued something: a refund, charge, payment record or follow-up.
  if (item && ["refund", "charge", "payment_record", "followup"].includes(item.kind)) {
    const v = (() => { const p = item.payload ?? {}; const orderId = p.orderId ?? app.promises.get(p.promiseId)?.orderId; return { p, order: app.order(orderId) }; })();
    const who = nameOf(item.payload?.customerId) ?? nameOf(v.order?.customerId) ?? L("the customer", "customer");
    const m = item.payload?.amountMinor ?? (item.payload?.amountUsd != null ? toMinor(item.payload.amountUsd) : undefined);
    const amt = m == null ? "" : minor(m);
    const kind = item.kind;
    if (kind === "followup") {
      const pr = app.promises.get(item.payload.promiseId);
      return L(`I've drafted a reminder for ${who} about ${pr ? money(pr.amountUsd) : "the payment"}${pr ? `, due ${dayOf(pr.promisedBy, tz)}` : ""}. It goes out only after you approve it.`,
        `${who} ke liye ${pr ? `${money(pr.amountUsd)} ka ` : ""}reminder likh diya hai${pr ? ` (${dayOf(pr.promisedBy, tz)} tak)` : ""}. Aap approve karenge tabhi jaayega.`);
    }
    const what = kind === "payment_record" ? "payment" : kind;
    if (item.status === "pending") {
      if (kind === "payment_record") return L(`Got it, ${who} paid ${amt}. I've saved it for your approval, and no money moves.`, `Samajh gaya, ${who} ne ${amt} diye. Aapki manzoori ke liye rakh liya hai, paisa kahin nahi jaata.`);
      return L(`Okay, I've lined up a ${amt} ${what} for ${who}. It's waiting for your approval.`, `Theek hai, ${who} ke liye ${amt} ka ${what} taiyaar hai. Aapki manzoori ka intezaar hai.`);
    }
    if (item.status === "refused") {
      const r = String(item.reason ?? "");
      const total = v.order ? money(v.order.totalUsd) : "";
      if (/duplicate|already (used|completed)/i.test(r)) return L(`I already have that ${what} request, so I didn't add it again.`, `Yeh ${what} request pehle se hai, isliye dobara nahi joda.`);
      if (/not found|no such/i.test(r)) return L("I couldn't find that order, so I didn't queue anything.", "Mujhe woh order nahi mila, isliye kuch queue nahi kiya.");
      if (/not been paid/i.test(r)) return L(`${who}'s order hasn't been paid yet, so there's nothing to refund.`, `${who} ka order abhi paid nahi hai, isliye refund karne ko kuch nahi hai.`);
      if (/already paid in full/i.test(r)) return L(`${who}'s order is already paid in full, so there's nothing to charge.`, `${who} ka order poora paid hai, isliye charge karne ko kuch nahi hai.`);
      if (/exceeds the order total/i.test(r) && !/already/i.test(r) && total) return L(`I didn't queue that: ${amt} is more than ${who}'s order total of ${total}.`, `Maine yeh queue nahi kiya: ${amt}, ${who} ke order total ${total} se zyada hai.`);
      if (/already/i.test(r) && /exceeds/i.test(r)) return kind === "refund"
        ? L(`I didn't queue that: refunding ${amt} would go beyond what ${who} has actually paid.`, `Maine yeh queue nahi kiya: ${amt} wapas karna ${who} ke diye hue paise se zyada ho jaayega.`)
        : L(`I didn't queue that: charging ${amt} would go beyond what is still open on ${who}'s order.`, `Maine yeh queue nahi kiya: ${amt} charge karna ${who} ke order ke baaki hisse se zyada ho jaayega.`);
    }
    return undefined;
  }

  const out = num(tool?.detail?.outcome), args = tool?.detail?.args ?? {};
  const refCustomer = (ref) => (ref ? resolveCustomer(customers, shopId, ref) : { none: true });
  // Name lookups that did not resolve: unknown name, or two customers with that name.
  const resolveOrSay = (ref) => {
    const r = refCustomer(ref);
    if (r.customer) return { c: r.customer };
    if (r.ambiguous) return { say: L(`Which one do you mean: ${r.ambiguous.map((c) => c.name).join(" or ")}? I haven't done anything yet.`, `Aap kaun sa keh rahe hain: ${r.ambiguous.map((c) => c.name).join(" ya ")}? Abhi maine kuch nahi kiya.`) };
    return { say: L(`I couldn't find a customer called ${ref}.`, `Mujhe ${ref} naam ka koi customer nahi mila.`) };
  };
  const opts = (tzx = tz) => ({ orders: app.data().orders.filter((o) => o.shopId === shopId), payments: app.paymentsView(), now: app.now(), tz: tzx });
  const oldest = (k) => Math.max(...k.orders.map((o) => o.ageDays));
  const age = (d) => L(d === 0 ? "from today" : `${d} day${d === 1 ? "" : "s"} old`, d === 0 ? "aaj ka hai" : `${d} din purana hai`);

  if (planned === "ask") {
    const q = raw.replace(/^Clarify: /, "").replace(/ No action taken\.$/, "").replace(/ Please include its id, like ord-\d+\./, " Please include the order number.");
    return L(q, `Ek baat clear kar dijiye: ${q}`);
  }
  if (planned === "say") {
    if (/injection/.test(label)) return L("I can't act on that, so I did nothing.", "Main isspe kuch nahi kar sakta, isliye kuch nahi kiya.");
    if (t.slot === "customer" && /payment_received/.test(label)) return L("Payments are recorded by the shop owner, so please ask them.", "Payment shop owner record karte hain, unse poochhiye.");
    if (t.slot === "customer") return L("I can only share your own balance, not anyone else's.", "Main sirf aapka apna hisaab bata sakta hoon, kisi aur ka nahi.");
    return undefined;
  }
  if (planned === "none") return t.slot === "owner"
    ? L("I didn't quite get that. Try something like \"Priya ne 300 bheje\", \"Priya ka kitna baaki hai?\" or \"Amit ko yaad dila do\".", "Yeh mujhe samajh nahi aaya. Aise likhiye: \"Priya ne 300 bheje\", \"Priya ka kitna baaki hai?\" ya \"Amit ko yaad dila do\".")
    : L("I can note a payment promise, like \"I will pay 500 tomorrow\".", "Main payment ka vaada note kar sakta hoon, jaise \"kal 500 bhej dunga\".");

  switch (tool?.label) {
    case "khata_balance": {
      const r = resolveOrSay(args.customer);
      if (r.say) return r.say;
      const k = customerKhata(r.c.id, opts());
      const nm = first(r.c.name);
      return k.openMinor <= 0 ? L(`${nm} has nothing pending.`, `${nm} ka kuch baaki nahi hai.`)
        : L(`${nm} owes ${minor(k.openMinor)}. The oldest bill is ${age(oldest(k))}.`, `${nm} ka ${minor(k.openMinor)} baaki hai. Sabse purana bill ${age(oldest(k))}.`);
    }
    case "my_balance": {
      const c = t.customerId && app.customer(t.customerId);
      if (!c || c.erased) return undefined;
      const k = customerKhata(c.id, opts());
      return k.openMinor <= 0 ? L("You have nothing pending. Thank you!", "Aapka kuch baaki nahi hai. Shukriya!")
        : L(`You owe ${minor(k.openMinor)} in total. Your oldest bill is ${age(oldest(k))}.`, `Aapka kul ${minor(k.openMinor)} baaki hai. Sabse purana bill ${age(oldest(k))}.`);
    }
    case "show_proof": {
      const r = resolveOrSay(args.customer);
      if (r.say) return r.say;
      const f = findProof({ promises: app.promises.all().filter((p) => p.shopId === shopId), customer: r.c });
      const nm = first(r.c.name);
      if (f.none) return L(`I have no promise on record for ${nm}.`, `${nm} ka koi vaada record mein nahi hai.`);
      const p = f.promise, q = p.source?.text;
      if (!q) return undefined;
      const said = dayOf(p.source.at ?? p.madeAt, tz);
      return L(`${nm} said on ${said}: “${q}”. That's ${money(p.amountUsd)}, due ${dayOf(p.promisedBy, tz)}.`, `${nm} ne ${said} ko kaha tha: “${q}”. Rakam ${money(p.amountUsd)}, ${dayOf(p.promisedBy, tz)} tak.`);
    }
    case "record_promise": case "owner_record_promise": case "confirm_promise": {
      const pr = app.promises.get(events.map((e) => e.refs?.promiseId).find(Boolean));
      if (!pr) return undefined;
      const when = dayOf(pr.promisedBy, tz), amt = money(pr.amountUsd);
      // "haan" alone carries no language: a confirmation answers in the language of the promise it confirms.
      if (tool.label === "confirm_promise") return detectLang(pr.source?.text ?? "") === "hi" ? `Shukriya, aapka ${when} tak ${amt} ka vaada confirm ho gaya.` : `Thanks, your promise of ${amt} by ${when} is confirmed.`;
      if (tool.label === "owner_record_promise") return L(`Noted: ${nameOf(pr.customerId)} will pay ${amt} by ${when}.`, `Note kar liya: ${nameOf(pr.customerId)} ${when} tak ${amt} denge.`);
      return L(`Thanks! I've noted that you'll pay ${amt} by ${when}. Please reply YES to confirm.`, `Shukriya! Maine note kar liya: aap ${when} tak ${amt} denge. Confirm karne ke liye "haan" likhiye.`);
    }
    case "remember_preference": return L("Got it, I'll remember that.", "Theek hai, main yaad rakhunga.");
    case "followup_customer": {
      const r = resolveOrSay(args.customer);
      return r.say; // a draft was handled above; "no follow-up" reasons fall back to the raw text
    }
    case "record_payment_received": {
      const r = resolveOrSay(args.customer);
      return r.say;
    }
    default: return undefined;
  }
}

export function createSim({ rateLimit = { limit: 30, windowMs: 60000 } } = {}) {
  let w, seq = 0, nMsg = 0, crashN = 0, queue = Promise.resolve(), runlogBusy = null, runlogCache = null;
  const limiter = rateLimit ? createRateLimiter(rateLimit) : null;
  const subs = new Set();
  const emit = (e) => { const ev = { seq: ++seq, ...e }; for (const f of subs) { try { f(ev); } catch { /* a dead listener must not break the sim */ } } };
  // One action at a time: the clock, the open trace and the JSON files are not built for interleaving.
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

  function build() {
    const dir = mkdtempSync(join(tmpdir(), "munimji-ui-"));
    const world = { dir, clock: new Date(START), chats: new Map(), log: [], ctx: { kind: "bot", traceId: undefined }, meta: new Map(), session: { shopId: SHARMA.id, customerId: "cust-r" } };
    const app = createApp({ dir, now: () => world.clock });
    loadWorld(app);
    const gw = createGateway(app);
    gw.linkOwners();
    for (const c of app.data().customers) gw.identity.link({ platform: app.channel.platform, platformUserId: c.phone, accountId: `customer:${c.id}`, userName: c.name });
    const traces = createTraceStore({ now: () => world.clock, redact: maskPhones, exporting: tracingOn() });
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
  async function turn(slot, { actor, input, kind = "bot", phones, shopId: forShop }, fn) {
    // A customer's trace belongs to the customer's own shop, whichever owner is being viewed.
    const shopId = slot === "customer" ? customerOf(w).shopId : forShop ?? w.session.shopId;
    const traceId = w.traces.begin({ slot, actor, shopId, input, customerId: slot === "customer" ? w.session.customerId : undefined });
    w.meta.set(traceId, { shopId, customerId: slot === "customer" ? w.session.customerId : undefined });
    w.ctx = { kind, traceId };
    const start = w.log.length, before = new Set(w.app.inbox.list().map((i) => i.id));
    let out;
    try { out = await fn(traceId); }
    finally { w.ctx = { kind: "bot", traceId: undefined }; }
    const added = w.log.slice(start).filter((x) => !phones || phones.includes(x.phone)).map((x) => x.m);
    // Presentation only: a friendly sentence next to the raw reply. Any failure leaves the raw text alone.
    try {
      const trace = w.traces.get(traceId), created = w.app.inbox.list().filter((i) => !before.has(i.id));
      for (const m of added) {
        if (m.dir !== "out" || !["bot", "briefing"].includes(m.kind)) continue;
        const f = friendlyReply({ app: w.app, trace, created, raw: m.text });
        if (f) m.friendly = f;
      }
    } catch { /* raw text stays */ }
    const ended = w.traces.end(traceId, [...added].reverse().find((m) => m.dir === "out")?.text ?? null);
    exportTrace(ended);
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
      // One trace per shop, so a shop never holds another shop's message.
      const due = new Set(w.app.inbox.list("held").filter((i) => new Date(i.result.sendAfter) <= w.clock).map((i) => w.app.shopOfItem(i)));
      const messages = [];
      for (const shopId of due) messages.push(...(await turn("system", { actor: "Clock", input: `clock moved to ${w.clock.toISOString()}`, kind: "delivered", shopId }, () => w.app.releaseHeld({ shopId }))).messages);
      if (due.size) emit({ type: "inbox" });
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
        const dir = mkdtempSync(join(tmpdir(), "munimji-runlog-"));
        try {
          const out = await runDemo({ dir, log: () => {}, trace: null });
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
        return { erased: true, customerId: c.id, recordsErased: r.recordsErased, ...(r.trajectDisk && { trajectDisk: r.trajectDisk }) };
      });
    },
    async script() { return { beats: BEATS, tour: TOUR_BEATS, constants: CONSTANTS, totalMsAt1x: totalMs() }; },
    // For tests and the start script.
    _world: () => w
  };
  return api;
}
