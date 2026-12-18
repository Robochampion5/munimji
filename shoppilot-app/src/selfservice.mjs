// Customer self-service: answers from the asking customer's own orders and payments only. Rules only, no model.
import { fmtMoney, toMinor } from "./money.mjs";

export const NOT_ON_ACCOUNT = "I can't find that order on your account.";
const NOT_ON_ACCOUNT_HI = "Yeh order aapke account par nahi mila (I can't find that order on your account).";

const orderTotal = (o) => o.totalMinor ?? toMinor(o.totalUsd);

// Paid = received + charge - refund for one order (payments view from the app). Open never below 0.
function ledger(order, payments) {
  let paid = 0;
  for (const p of payments) {
    if (p.orderId !== order.id) continue;
    if (p.kind === "received" || p.kind === "charge") paid += p.amountMinor;
    else if (p.kind === "refund") paid -= p.amountMinor;
    else throw new Error(`answerSelf: unknown payment kind ${p.kind}`);
  }
  const total = orderTotal(order);
  const settled = Math.max(0, paid); // a refund larger than what was paid cannot make the paid amount negative
  return { total, paid: settled, open: Math.max(0, total - settled) };
}

export function answerSelf({ kind, customer, orders, payments = [], orderId, currency = "USD", lang = "en" } = {}) {
  if (kind !== "order_status" && kind !== "balance") throw new Error(`answerSelf: unknown kind ${kind}`);
  if (!customer?.id) throw new Error("answerSelf: customer with id is required");
  if (!Array.isArray(orders) || !Array.isArray(payments)) throw new Error("answerSelf: orders and payments must be arrays");
  const hi = lang === "hi";
  // Only this customer's orders, in this shop when the shop is known.
  const mine = orders.filter((o) => o.customerId === customer.id && (!customer.shopId || !o.shopId || o.shopId === customer.shopId));
  const scoped = orderId ? mine.filter((o) => o.id === orderId) : mine;
  if (orderId && !scoped.length) return hi ? NOT_ON_ACCOUNT_HI : NOT_ON_ACCOUNT;
  if (!mine.length) return hi ? "Aapke account par koi order nahi hai." : "You have no orders on record.";
  const fmt = (m) => fmtMoney(m, currency);
  const rows = scoped.map((o) => ({ id: o.id, status: o.status, ...ledger(o, payments) }));

  if (kind === "order_status") {
    return rows
      .map((r) => hi
        ? `${r.id}: status ${r.status}, total ${fmt(r.total)}, paid ${fmt(r.paid)}, baaki ${fmt(r.open)}`
        : `${r.id}: ${r.status}, total ${fmt(r.total)}, paid ${fmt(r.paid)}, open ${fmt(r.open)}`)
      .join("\n");
  }
  const openMinor = rows.reduce((s, r) => s + r.open, 0);
  if (hi) return openMinor ? `Aapka baaki ${fmt(openMinor)} hai.` : "Aapka koi baaki nahi hai.";
  return openMinor ? `Your balance is ${fmt(openMinor)}.` : "You have no balance due.";
}
