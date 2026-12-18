// Reconciliation rules: record a received payment against an order. Moves no money; the owner approves the request first.
import { join } from "node:path";
import { jsonFile } from "./store.mjs";
import { orderBalance } from "./khata.mjs";
import { fmtMoney, toMinor, toMajor } from "./money.mjs";

export function createReceipts(dir) {
  const store = jsonFile(join(dir, "receipts.json"), []);
  const all = () => store.read();
  const keyUsed = (key) => all().some((r) => r.key === key);
  return {
    all,
    keyUsed,
    // Erasure: blank the stored source message of this customer's receipts (amounts and keys stay).
    scrub: (customerId) => store.update((list) => list.filter((r) => r.customerId === customerId && r.source != null).map((r) => { r.source = null; return r; }).length),
    add(row) {
      if (!Number.isInteger(row.amountMinor) || row.amountMinor <= 0) throw new Error("receipt amountMinor must be a positive whole number");
      if (!row.key) throw new Error("receipt key is required");
      // Read-modify-write inside jsonFile; a duplicate key throws instead of being stored twice.
      return store.update((list) => {
        if (list.some((r) => r.key === row.key)) throw new Error(`duplicate: key ${row.key} already used`);
        const saved = { kind: "received", ...row };
        list.push(saved);
        return saved;
      });
    }
  };
}

const OPEN_PROMISE = ["confirmed", "overdue", "partial"];
const madeMs = (x) => new Date(x.madeAt).getTime();

export function chooseOrder({ customerId, orders, payments, promises = [], orderId }) {
  const mine = orders.filter((o) => o.customerId === customerId);
  if (orderId) {
    const order = mine.find((o) => o.id === orderId);
    return order ? { order } : { error: "that order is not yours" };
  }
  const open = mine.filter((o) => orderBalance(o, payments).openMinor > 0);
  const latestFirst = promises.filter((p) => p.customerId === customerId && OPEN_PROMISE.includes(p.status) && p.orderId).sort((a, b) => madeMs(b) - madeMs(a));
  for (const p of latestFirst) {
    const order = open.find((o) => o.id === p.orderId);
    if (order) return { order };
  }
  if (open.length === 0) return { error: "no open balance for this customer" };
  const oldest = [...open].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || (a.id < b.id ? -1 : 1))[0];
  return { order: oldest };
}

export function autoKey(orderId, amountMinor) {
  return `auto-rec-${orderId}-${amountMinor}`;
}

// Returns a refusal reason, or undefined when the receipt may be queued. `receipts` is an array or a createReceipts store.
// currency: when given, amounts in the message carry the shop's symbol; the app always passes it.
export function checkReceipt({ order, amountMinor, key, payments, waiting = [], receipts = [], currency }) {
  if (!order) throw new Error("checkReceipt needs an order");
  if (!Number.isInteger(amountMinor)) return "amount must be a whole number of minor units";
  if (amountMinor <= 0) return "amount must be positive";
  if (!key) return "idempotency key is required";
  const waitingMinor = waiting.reduce((s, w) => s + w.amountMinor, 0);
  const open = orderBalance(order, payments).openMinor - waitingMinor;
  if (amountMinor > open) return `amount exceeds the open balance of ${currency ? fmtMoney(Math.max(0, open), currency) : toMajor(Math.max(0, open))}`;
  const rows = typeof receipts.all === "function" ? receipts.all() : receipts;
  if (rows.some((r) => r.key === key) || waiting.some((w) => w.key === key)) return `duplicate: key ${key} already used`;
  return undefined;
}

// `payments` already include the new receipt. Kept when the order is fully paid or the promised amount is covered.
export function promiseAfterReceipt({ promise, order, payments }) {
  const b = orderBalance(order, payments);
  if (b.openMinor === 0) return "kept";
  const promisedMinor = promise.amountMinor ?? toMinor(promise.amountUsd);
  return b.paidMinor - b.refundedMinor >= promisedMinor ? "kept" : "partial";
}
