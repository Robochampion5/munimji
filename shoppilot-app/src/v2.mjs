// v2 tools: khata, reconciliation, proof, self-service, briefing, owner-relayed promises, v2 follow-ups.
// Everything here only reads, or queues something for the owner. Nothing moves money or messages.
import { tool } from "@omega/core";
import { detectLang } from "./lang/index.mjs";
import { resolveCustomer } from "./people.mjs";
import { customerKhata, describeKhata, describeTopDebtors, topDebtors } from "./khata.mjs";
import { chooseOrder } from "./reconcile.mjs";
import { describeProof, findProof } from "./proof.mjs";
import { answerSelf } from "./selfservice.mjs";
import { buildBriefing } from "./briefing.mjs";
import { decideFollowup, draftFollowupV2, escalationLevel, sandboxUpiLink } from "./followup.mjs";
import { fmtMoney, toMinor } from "./money.mjs";
import { localParts } from "./tz.mjs";

export const NOT_ON_FILE = "I don't have this number on file. Ask the shop owner to approve your pairing.";

// Facts about one promise, shared by lookup_promise, the nightly drafter and the owner's "remind X".
export async function followupFacts(app, promiseId) {
  const promise = app.promises.get(promiseId);
  const today = localParts(app.now(), app.shop(promise?.shopId).timezone).date;
  if (!promise) return { promise: null, today };
  return {
    promise, customer: app.customer(promise.customerId), order: app.order(promise.orderId) ?? null, shop: app.shop(promise.shopId),
    preferences: (await app.memory.recall(promise.customerId)).map((r) => r.content),
    pendingFollowups: app.inbox.list("pending").filter((i) => i.kind === "followup" && i.payload.promiseId === promiseId).length,
    today
  };
}

export function composeFollowup({ promise, customer, order, shop }) {
  const lang = customer.lang ?? detectLang(promise.source?.text ?? "");
  const upiLink = shop.currency === "INR" ? sandboxUpiLink({ shop, orderId: promise.orderId, amountMinor: toMinor(promise.amountUsd) }) : undefined;
  return draftFollowupV2({ promise, customer, order, shop, level: escalationLevel(promise.followups ?? 0), lang, upiLink });
}

export function queueFollowup(app, { promiseId, text, epoch }) {
  const p = app.promises.get(promiseId);
  if (!p) return { error: "no such promise" };
  app.promises.update(p.id, { status: "overdue" });
  const item = app.inbox.add({ kind: "followup", summary: `follow-up to ${p.customerId} for ${p.id}`, payload: { promiseId, customerId: p.customerId, text, epoch } });
  return { queued: item.id, text };
}

export function briefingFor(app, shopId, lang) {
  const shop = app.shop(shopId), inShop = (r) => r.shopId === shop.id, d = app.data();
  return buildBriefing({ shop, customers: d.customers.filter(inShop), orders: d.orders.filter(inShop), promises: app.promises.all().filter(inShop), payments: app.paymentsView(), pendingApprovals: app.inbox.list("pending").length, now: app.now(), lang: lang ?? (shop.ownerLang === "hinglish" ? "hi" : "en") }).text;
}

export function v2Tools(app, { shopId, customerId, messageText = "" } = {}) {
  const shop = app.shop(shopId), tz = shop.timezone, lang = detectLang(messageText);
  const inShop = (r) => !shopId || r.shopId === shopId;
  const customers = () => app.data().customers.filter(inShop), orders = () => app.data().orders.filter(inShop);
  const promises = () => app.promises.all().filter(inShop);
  const pick = (ref) => {
    const r = resolveCustomer(customers(), shopId, ref);
    if (r.customer) return r;
    return { text: r.ambiguous ? `Which ${ref} do you mean: ${r.ambiguous.map((c) => c.name).join(" or ")}? No action taken.` : `No customer matches ${ref}.` };
  };
  const common = { now: app.now(), tz };
  const ro = { annotations: { readOnly: true } };
  const none = (c) => (!c || c.erased) && { text: NOT_ON_FILE }; // an erased customer reads as not on file
  return [
    tool({ name: "khata_balance", description: "What a customer owes, with aging.", inputSchema: { customer: "string" }, ...ro,
      execute: ({ customer }) => { const r = pick(customer); return r.text ? r : { text: describeKhata(customerKhata(r.customer.id, { orders: orders(), payments: app.paymentsView(), ...common }), { customer: r.customer, currency: shop.currency, lang }) }; } }),
    tool({ name: "top_debtors", description: "Customers who owe the most.", inputSchema: { limit: "number" }, ...ro,
      execute: ({ limit }) => ({ text: describeTopDebtors(topDebtors({ customers: customers(), orders: orders(), payments: app.paymentsView(), limit: limit || 5, ...common }), { currency: shop.currency, lang }) }) }),
    tool({ name: "record_payment_received", description: "Queue a received-payment record for the owner to approve. Moves no money.",
      inputSchema: { customer: "string", orderId: "string", amount: "number", idempotencyKey: "string" },
      execute: ({ customer, orderId, amount, idempotencyKey }) => {
        const r = pick(customer);
        if (r.text) return r;
        const chosen = chooseOrder({ customerId: r.customer.id, orders: orders(), payments: app.paymentsView(), promises: promises(), orderId: orderId || undefined });
        const i = app.requestReceipt({ customerId: r.customer.id, order: chosen.order, orderId: chosen.order?.id ?? orderId, amountMinor: toMinor(amount), key: idempotencyKey || undefined, error: chosen.error, source: { text: messageText, sender: "owner", at: app.now().toISOString() } });
        return { inboxId: i.id, status: i.status, reason: i.reason };
      } }),
    tool({ name: "show_proof", description: "Quote what a customer promised, from the stored message.", inputSchema: { customer: "string" }, ...ro,
      execute: ({ customer }) => { const r = pick(customer); return r.text ? r : { text: describeProof({ found: findProof({ promises: promises(), customer: r.customer }), customer: r.customer, tz, lang, currency: shop.currency }) }; } }),
    tool({ name: "owner_record_promise", description: "Record a promise the customer made to the owner.", inputSchema: { customer: "string", orderId: "string", amount: "number", promisedBy: "string" },
      execute: ({ customer, orderId, amount, promisedBy }) => {
        const r = pick(customer);
        if (r.text) return r;
        const chosen = chooseOrder({ customerId: r.customer.id, orders: orders(), payments: app.paymentsView(), promises: promises(), orderId: orderId || undefined });
        if (chosen.error) return { text: `Sorry: ${chosen.error}.` };
        const p = app.promises.record({ shopId: chosen.order.shopId, customerId: r.customer.id, orderId: chosen.order.id, amountUsd: amount, promisedBy, status: "confirmed", source: { text: messageText, sender: "owner", at: app.now().toISOString() } });
        return { promiseId: p.id, status: p.status, text: `Noted ${p.id}: ${fmtMoney(toMinor(amount), shop.currency)} from ${r.customer.name} for ${p.orderId} by ${promisedBy}.` };
      } }),
    tool({ name: "briefing", description: "Morning briefing for the owner.", inputSchema: {}, ...ro,
      execute: () => ({ text: briefingFor(app, shopId, shop.ownerLang === "hinglish" ? "hi" : lang) }) }),
    tool({ name: "followup_customer", description: "Draft a follow-up for a customer's open promise, for the owner to approve. Does not send.", inputSchema: { customer: "string" },
      execute: async ({ customer }) => {
        const r = pick(customer);
        if (r.text) return r;
        const mine = promises().filter((p) => p.customerId === r.customer.id && ["confirmed", "overdue", "partial"].includes(p.status));
        const p = mine.at(-1);
        if (!p) return { text: `No follow-up: ${r.customer.name} has no open promise.` };
        const facts = await followupFacts(app, p.id), d = decideFollowup(facts);
        if (!d.send) return { text: `No follow-up: ${d.reason}.` };
        const q = queueFollowup(app, { promiseId: p.id, text: composeFollowup(facts), epoch: facts.today });
        return q;
      } }),
    tool({ name: "my_orders", description: "The asking customer's own orders.", inputSchema: { orderId: "string" }, ...ro,
      execute: ({ orderId }) => { const c = customerId && app.customer(customerId); return none(c) || { text: answerSelf({ kind: "order_status", customer: c, orders: app.data().orders, payments: app.paymentsView(), orderId: orderId || undefined, currency: shop.currency, lang, ...common }) }; } }),
    tool({ name: "my_balance", description: "The asking customer's own balance.", inputSchema: {}, ...ro,
      execute: () => { const c = customerId && app.customer(customerId); return none(c) || { text: answerSelf({ kind: "balance", customer: c, orders: app.data().orders, payments: app.paymentsView(), currency: shop.currency, lang, ...common }) }; } })
  ];
}
