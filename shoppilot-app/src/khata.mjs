// Khata: what each customer owes, in whole minor units. Pure: takes `now` and `tz`, never reads the clock.
import { localParts, daysBetween } from "./tz.mjs";
import { toMinor, fmtMoney } from "./money.mjs";

const bucketOf = (age) => (age <= 7 ? "0-7" : age <= 30 ? "8-30" : "30+");
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// order.totalMinor wins; legacy totalUsd (major units) is converted once here.
function orderTotal(order) {
  const total = order.totalMinor ?? toMinor(order.totalUsd);
  if (!Number.isInteger(total) || total < 0) throw new Error(`order ${order.id}: total must be a whole, non-negative amount`);
  return total;
}

export function orderBalance(order, payments) {
  const totalMinor = orderTotal(order);
  let paidMinor = 0, refundedMinor = 0;
  for (const p of payments) {
    if (p.orderId !== order.id) continue;
    if (!Number.isInteger(p.amountMinor)) throw new Error(`payment ${p.key}: amountMinor must be a whole number`);
    if (p.kind === "refund") refundedMinor += p.amountMinor;
    else if (p.kind === "received" || p.kind === "charge") paidMinor += p.amountMinor;
  }
  const openMinor = Math.max(0, totalMinor - paidMinor + refundedMinor);
  return { orderId: order.id, totalMinor, paidMinor, refundedMinor, openMinor };
}

export function customerKhata(customerId, { orders, payments, now, tz = "UTC" }) {
  const today = localParts(now, tz).date;
  const open = [];
  for (const order of orders) {
    if (order.customerId !== customerId) continue;
    const openMinor = orderBalance(order, payments).openMinor;
    if (openMinor <= 0) continue;
    const ageDays = daysBetween(localParts(new Date(order.createdAt), tz).date, today);
    open.push({ orderId: order.id, openMinor, ageDays, bucket: bucketOf(ageDays) });
  }
  const buckets = { "0-7": 0, "8-30": 0, "30+": 0 };
  for (const o of open) buckets[o.bucket] += o.openMinor;
  return { customerId, openMinor: open.reduce((s, o) => s + o.openMinor, 0), orders: open, buckets };
}

export function topDebtors({ customers, orders, payments, now, tz = "UTC", limit = 5 }) {
  const list = [];
  for (const c of customers) {
    const k = customerKhata(c.id, { orders, payments, now, tz });
    if (k.openMinor <= 0) continue;
    list.push({ customerId: c.id, name: c.name ?? c.id, openMinor: k.openMinor, oldestAgeDays: Math.max(...k.orders.map((o) => o.ageDays)) });
  }
  return list.sort((a, b) => b.openMinor - a.openMinor || byName(a, b)).slice(0, limit);
}

export function describeKhata(khata, { customer, currency = "USD", lang = "en" }) {
  const name = customer?.name ?? khata.customerId;
  const hi = lang === "hi";
  if (khata.openMinor === 0) return hi ? `${name} ka koi baaki nahi hai.` : `${name} owes nothing.`;
  const m = (minor) => fmtMoney(minor, currency);
  const [a, b, c] = ["0-7", "8-30", "30+"].map((k) => m(khata.buckets[k]));
  const head = hi ? `${name} ka baaki: ${m(khata.openMinor)}` : `${name} owes ${m(khata.openMinor)}`;
  const aging = hi ? `Umar: 0-7 din ${a}, 8-30 din ${b}, 30+ din ${c}` : `Aging: 0-7 days ${a}, 8-30 days ${b}, 30+ days ${c}`;
  return `${head}\n${aging}`;
}

export function describeTopDebtors(list, { currency = "USD", lang = "en" }) {
  const hi = lang === "hi";
  if (list.length === 0) return hi ? "Abhi kisi ka baaki nahi hai." : "No one owes anything right now.";
  const lines = list.map((d, i) => `${i + 1}. ${d.name}: ${fmtMoney(d.openMinor, currency)}`);
  return [hi ? "Sabse zyada baaki:" : "Top debtors:", ...lines].join("\n");
}
