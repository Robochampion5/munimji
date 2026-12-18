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

export function createApp({ dir = stateDir(), now = () => new Date(), env = process.env, channel, payments: paymentOverrides = {} } = {}) {
  const data = jsonFile(join(dir, "data.json"), { shops: [], customers: [], orders: [], refundRequests: [] });
  const app = {
    dir, now, env,
    channel: channel ?? createMockChannel(dir),
    inbox: createInbox(dir, { now }),
    promises: createPromises(dir, { now }),
    memory: createMemory(dir, { now }),
    data: () => data.read(),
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
  app.payments = createPayments({ dir, getOrder: app.order, reserved, ...paymentOverrides });

  // Queue a refund/charge. The guard runs now so a bad request is refused (and shown) instead of waiting for a human.
  app.requestPayment = (kind, req) => {
    const { orderId, amountUsd, idempotencyKey } = req;
    const dup = app.inbox.list().find((i) => i.kind === kind && i.payload.idempotencyKey === idempotencyKey && i.status !== "denied" && i.status !== "refused");
    if (dup) return app.inbox.add({ kind, status: "refused", summary: `${kind} $${amountUsd} on ${orderId}`, payload: req, reason: `duplicate of ${dup.id} (same idempotency key)` });
    const used = app.payments.keyUsed(kind, idempotencyKey);
    if (used) return app.inbox.add({ kind, status: "refused", summary: `${kind} $${amountUsd} on ${orderId}`, payload: req, reason: `duplicate: key ${idempotencyKey} already completed` });
    // Money already moved (ledger) plus requests still waiting for approval, so two pending refunds can't add up past the total.
    const waiting = app.inbox.list().filter((i) => i.kind === kind && ["pending", "approved"].includes(i.status) && i.payload.orderId === orderId).reduce((t, i) => t + i.payload.amountUsd, 0);
    const reason = checkPayment(kind, { order: app.order(orderId), amountUsd, settledUsd: app.payments.settled(kind, orderId) + waiting });
    if (reason) return app.inbox.add({ kind, status: "refused", summary: `${kind} $${amountUsd} on ${orderId}`, payload: req, reason });
    // A keyless request (derived key) repeating a waiting one is a duplicate; explicit keys state intent, so they are not matched on amount.
    const twin = String(idempotencyKey).startsWith("auto-") && app.inbox.list("pending").find((i) => i.kind === kind && i.payload.orderId === orderId && i.payload.amountUsd === amountUsd);
    if (twin) return app.inbox.add({ kind, status: "refused", summary: `${kind} $${amountUsd} on ${orderId}`, payload: req, reason: `duplicate of ${twin.id} (same order and amount already waiting)` });
    return app.inbox.add({ kind, summary: `${kind} $${amountUsd} on ${orderId}`, payload: req });
  };

  app.approve = async (id) => {
    const item = app.inbox.decide(id, "approved");
    try {
      if (item.kind === "followup") {
        const c = app.customer(item.payload.customerId);
        const sent = await app.channel.send(c.phone, item.payload.text);
        if (!sent.success) throw new Error(sent.error ?? "send failed");
        const p = app.promises.get(item.payload.promiseId);
        app.promises.update(p.id, { followups: (p.followups ?? 0) + 1 });
        return app.inbox.finish(id, "executed", { sentTo: c.phone });
      }
      const r = await app.payments[item.kind](item.payload);
      return app.inbox.finish(id, r.ok ? "executed" : "failed", r);
    } catch (e) {
      return app.inbox.finish(id, "failed", { error: String(e.message ?? e) });
    }
  };
  app.deny = (id) => app.inbox.decide(id, "denied");
  return app;
}
