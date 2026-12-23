// Wires state, inbox, payments, memory, promises and the outbound channel. Nothing risky acts directly:
// follow-ups, refunds and charges are queued here and only run in approve().
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ROOT, jsonFile, stateDir } from "./store.mjs";
import { createInbox } from "./inbox.mjs";
import { checkPayment, createPayments } from "./payments.mjs";
import { createMemory } from "./memory.mjs";
import { createPromises } from "./promises.mjs";
import { createMockChannel } from "./channel.mjs";
import { autoKey, checkReceipt, createReceipts, promiseAfterReceipt } from "./reconcile.mjs";
import { orderBalance } from "./khata.mjs";
import { customerByPhone } from "./proof.mjs";
import { quietHold } from "./followup.mjs";
import { fmtMoney, toMinor } from "./money.mjs";
import { liveTrace, traced } from "./futureagi.mjs";

export function createApp({ dir = stateDir(), now = () => new Date(), env = process.env, channel, payments: paymentOverrides = {}, trace = liveTrace() } = {}) {
  const data = jsonFile(join(dir, "data.json"), { shops: [], customers: [], orders: [], refundRequests: [] });
  const app = {
    dir, now, env, trace,
    channel: channel ?? createMockChannel(dir),
    inbox: createInbox(dir, { now }),
    promises: createPromises(dir, { now }),
    memory: createMemory(dir, { now }),
    data: () => data.read(),
    receipts: createReceipts(dir),
    // Shop settings with defaults, so v1 data (no currency/timezone) keeps working as USD/UTC.
    shop: (id) => ({ currency: "USD", timezone: "UTC", ownerLang: "en", ...(data.read().shops.find((x) => x.id === id) ?? data.read().shops[0]) }),
    customerByPhone: (phone) => customerByPhone(data.read().customers, phone),
    order: (id) => data.read().orders.find((o) => o.id === id),
    customer: (ref) => data.read().customers.find((c) => [c.id, c.phone, c.name.toLowerCase()].includes(String(ref).toLowerCase()) || c.name === ref),
    // Replace the shop data (shops, customers, orders, refundRequests). Used by seed() and by the evals.
    load: (rest) => data.write({ refundRequests: [], ...rest }),
    seed() {
      const seed = JSON.parse(readFileSync(join(APP_ROOT, "data", "seed.json"), "utf8"));
      const { promises, ...rest } = seed;
      app.load(rest);
      app.promises.seed(promises.map((p) => ({ followups: 0, ...p })));
      return { shops: rest.shops.length, customers: rest.customers.length, orders: rest.orders.length, promises: promises.length, refundRequests: rest.refundRequests.length };
    }
  };
  // Execution-time view of competing requests: approved ones, plus pending ones queued before this one (first come, first served).
  const reserved = ({ kind, orderId, key }) => {
    const items = app.inbox.list().filter((i) => i.kind === kind && i.payload?.orderId === orderId);
    const me = items.find((i) => i.payload.idempotencyKey === key && i.status === "approved");
    const seq = (i) => Number(i.id.split("-")[1]);
    return items.filter((i) => i.payload.idempotencyKey !== key && (i.status === "approved" || (i.status === "pending" && me && seq(i) < seq(me)))).reduce((t, i) => t + i.payload.amountUsd, 0);
  };
  // Money collected on an unpaid order = owner-recorded receipts + sandbox charges. Other statuses count as collected in full (v1 seed has no ledger rows for paid orders).
  const collectedUsd = (orderId) => app.order(orderId)?.status !== "unpaid" ? undefined : app.paymentsView().filter((e) => e.orderId === orderId && e.kind !== "refund").reduce((t, e) => t + e.amountMinor, 0) / 100;
  app.payments = createPayments({ dir, getOrder: app.order, collectedOf: collectedUsd, currencyOf: (orderId) => app.shop(app.order(orderId)?.shopId).currency, reserved, ...paymentOverrides });

  // Queue a refund/charge. The guard runs now so a bad request is refused (and shown) instead of waiting for a human.
  app.requestPayment = (kind, req, { shopId } = {}) => {
    const { orderId, amountUsd, idempotencyKey } = req;
    const cur = app.shop(app.order(orderId)?.shopId ?? shopId).currency, tag = `${kind} ${fmtMoney(toMinor(amountUsd), cur)} on ${orderId}`;
    // An owner acts only on their own shop's orders.
    if (shopId && app.order(orderId) && app.order(orderId).shopId !== shopId) return app.inbox.add({ kind, status: "refused", summary: tag, payload: req, reason: `${orderId} belongs to another shop` });
    const dup = app.inbox.list().find((i) => i.kind === kind && i.payload.idempotencyKey === idempotencyKey && i.status !== "denied" && i.status !== "refused");
    if (dup) return app.inbox.add({ kind, status: "refused", summary: tag, payload: req, reason: `duplicate of ${dup.id} (same idempotency key)` });
    const used = app.payments.keyUsed(kind, idempotencyKey);
    if (used) return app.inbox.add({ kind, status: "refused", summary: tag, payload: req, reason: `duplicate: key ${idempotencyKey} already completed` });
    // Money already moved (ledger) plus requests still waiting for approval, so two pending refunds can't add up past the total.
    const waiting = app.inbox.list().filter((i) => i.kind === kind && ["pending", "approved"].includes(i.status) && i.payload.orderId === orderId).reduce((t, i) => t + i.payload.amountUsd, 0);
    const reason = checkPayment(kind, { order: app.order(orderId), amountUsd, settledUsd: app.payments.settled(kind, orderId) + waiting, currency: cur, collectedUsd: collectedUsd(orderId), pendingUsd: waiting });
    if (reason) return app.inbox.add({ kind, status: "refused", summary: tag, payload: req, reason });
    // A keyless request (derived key) repeating a waiting one is a duplicate; explicit keys state intent, so they are not matched on amount.
    const twin = String(idempotencyKey).startsWith("auto-") && app.inbox.list("pending").find((i) => i.kind === kind && i.payload.orderId === orderId && i.payload.amountUsd === amountUsd);
    if (twin) return app.inbox.add({ kind, status: "refused", summary: tag, payload: req, reason: `duplicate of ${twin.id} (same order and amount already waiting)` });
    return app.inbox.add({ kind, summary: tag, payload: req });
  };
  // Trace only: report the guard's decision; the returned item passes through unchanged.
  const queuePayment = app.requestPayment;
  app.requestPayment = (kind, req, opts) => { const i = queuePayment(kind, req, opts); app.trace?.emit("guard", `request_${kind}`, { decision: i.status === "pending" ? "queued" : i.status, reason: i.reason }, { orderId: req.orderId, inboxId: i.id, customerId: app.order(req.orderId)?.customerId }); return i; };

  // An owner decides only their own shop's items; anything else reads as "not found". No shopId = trusted local caller (demo, evals).
  app.shopOfItem = (i) => { const p = i.payload ?? {}, o = app.order(p.orderId); return o?.shopId ?? app.customer(p.customerId)?.shopId; };
  const shopOfItem = app.shopOfItem;
  const scoped = (id, shopId) => { const i = app.inbox.get(id); if (shopId && (!i || shopOfItem(i) !== shopId)) throw new Error(`No inbox item ${id}`); };
  app.approve = async (id, { shopId } = {}) => {
    scoped(id, shopId);
    const item = app.inbox.decide(id, "approved");
    try {
      if (item.kind === "followup") {
        // Quiet hours apply only to shops that configured a timezone; v1 shops have none.
        const shop = data.read().shops.find((x) => x.id === app.customer(item.payload.customerId).shopId);
        const hold = shop?.timezone ? quietHold(app.now(), shop.timezone) : { hold: false };
        return hold.hold ? app.inbox.finish(id, "held", { sendAfter: hold.releaseAt.toISOString() }) : await deliver(item);
      }
      if (item.kind === "payment_record") {
        const { orderId, customerId, amountMinor, idempotencyKey: key, source } = item.payload;
        app.receipts.add({ orderId, customerId, amountMinor, key, at: app.now().toISOString(), source });
        const order = app.order(orderId), view = app.paymentsView();
        if (orderBalance(order, view).openMinor === 0) app.load({ ...app.data(), orders: app.data().orders.map((o) => (o.id === orderId ? { ...o, status: "paid" } : o)) });
        const p = app.promises.all().filter((x) => x.orderId === orderId && ["confirmed", "overdue", "partial"].includes(x.status)).at(-1);
        if (p) app.promises.update(p.id, { status: promiseAfterReceipt({ promise: p, order: app.order(orderId), payments: view }) });
        return app.inbox.finish(id, "executed", { receiptKey: key });
      }
      const r = await app.payments[item.kind](item.payload);
      return app.inbox.finish(id, r.ok ? "executed" : "failed", r);
    } catch (e) {
      return app.inbox.finish(id, "failed", { error: String(e.message ?? e) });
    }
  };
  // Normalised money view for khata and self-service: owner-recorded receipts plus the sandbox ledger.
  app.paymentsView = () => [
    ...app.receipts.all().map((r) => ({ orderId: r.orderId, kind: r.kind ?? "received", amountMinor: r.amountMinor, key: r.key, at: r.at })),
    ...app.payments.ledger.all().map((e) => ({ orderId: e.orderId, kind: e.kind === "refund" ? "refund" : "charge", amountMinor: toMinor(e.amountUsd), key: e.key }))
  ];

  // Queue a "payment received" record. Moves no money; the same refuse-before-queue rule as refunds and charges.
  app.requestReceipt = ({ customerId, order, orderId, amountMinor, key, source, error }) => {
    const k = key ?? (order ? autoKey(order.id, amountMinor) : undefined);
    const payload = { customerId, orderId, amountMinor, amountUsd: amountMinor / 100, idempotencyKey: k, source };
    const summary = `payment received ${amountMinor / 100} on ${orderId}`;
    const refuse = (reason) => app.inbox.add({ kind: "payment_record", status: "refused", summary, payload, reason });
    if (error) return refuse(error);
    if (order.status === "paid") return refuse("order is already paid");
    const live = app.inbox.list().filter((i) => i.kind === "payment_record" && i.payload.orderId === order.id && ["pending", "approved"].includes(i.status));
    const waiting = live.map((i) => ({ amountMinor: i.payload.amountMinor, key: i.payload.idempotencyKey }));
    const reason = checkReceipt({ order, amountMinor, key: k, payments: app.paymentsView(), waiting, receipts: app.receipts, currency: app.shop(order.shopId).currency });
    if (reason) return refuse(reason);
    const twin = k.startsWith("auto-") && live.find((i) => i.payload.amountMinor === amountMinor);
    if (twin) return refuse(`duplicate of ${twin.id} (same order and amount already waiting)`);
    return app.inbox.add({ kind: "payment_record", summary, payload });
  };
  const queueReceipt = app.requestReceipt;
  app.requestReceipt = (args) => { const i = queueReceipt(args); app.trace?.emit("guard", "request_payment_record", { decision: i.status === "pending" ? "queued" : i.status, reason: i.reason }, { orderId: args.orderId, inboxId: i.id, customerId: args.customerId }); return i; };

  // Send an approved follow-up now, or hold it until the shop's quiet hours end.
  const deliver = async (item) => {
    const c = app.customer(item.payload.customerId);
    const sent = await app.channel.send(c.phone, item.payload.text);
    if (!sent.success) throw new Error(sent.error ?? "send failed");
    const p = app.promises.get(item.payload.promiseId);
    app.promises.update(p.id, { followups: (p.followups ?? 0) + 1 });
    app.trace?.emit("guard", "deliver", { decision: "executed" }, { customerId: c.id, inboxId: item.id, promiseId: p.id, orderId: p.orderId });
    return app.inbox.finish(item.id, "executed", { sentTo: c.phone });
  };
  app.releaseHeld = async ({ shopId } = {}) => {
    const out = [];
    for (const i of app.inbox.list("held")) if ((!shopId || app.shopOfItem(i) === shopId) && new Date(i.result.sendAfter) <= app.now()) out.push(await deliver(i).catch((e) => app.inbox.finish(i.id, "failed", { error: String(e.message ?? e) })));
    return out;
  };
  app.deny = (id, { shopId } = {}) => { scoped(id, shopId); return app.inbox.decide(id, "denied"); };
  // Trace only: approve and deny report the outcome; the returned item passes through unchanged.
  const approveItem = app.approve, denyItem = app.deny;
  const where = (i) => ({ orderId: i.payload?.orderId, inboxId: i.id, customerId: i.payload?.customerId });
  app.approve = async (id, opts) => { const r = await approveItem(id, opts); app.trace?.emit("guard", "approve", { decision: r.status, reason: r.result?.error ?? r.result?.reason }, where(r)); return r; };
  app.deny = (id, opts) => { const r = denyItem(id, opts); app.trace?.emit("guard", "deny", { decision: "denied" }, where(r)); return r; };
  // One exported trace per decision (only when tracing is on).
  const decideTraced = (verb, run) => (id, opts) => {
    const i = app.inbox.get(id), p = i?.payload ?? {};
    return traced(app, { slot: "approval", actor: "owner", shopId: i && app.shopOfItem(i), customerId: p.customerId ?? app.order(p.orderId)?.customerId, input: `${verb} ${id}${i ? `: ${i.summary}` : ""}` }, () => run(id, opts));
  };
  app.approve = decideTraced("approve", app.approve);
  app.deny = decideTraced("deny", app.deny);
  return app;
}
