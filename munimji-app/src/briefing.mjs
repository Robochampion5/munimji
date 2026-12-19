// Owner morning briefing: rules only, deterministic. Items are promises whose order is still unpaid.
import { toMinor, fmtMoney } from "./money.mjs";
import { localParts, addDays } from "./tz.mjs";

const OPEN_STATUSES = ["confirmed", "overdue", "partial"];
const sum = (items) => items.reduce((t, i) => t + i.amountMinor, 0);

const LABELS = {
  en: { due: "Due today", overdue: "Overdue", pending: "Approvals pending", week: "Expected this week", zero: "nothing", pendingZero: "nothing pending, sab theek hai" },
  hi: { due: "Aaj due", overdue: "Overdue", pending: "Approvals pending", week: "Is hafte expected", zero: "kuch nahi", pendingZero: "nothing pending, sab theek hai" },
};

export function buildBriefing({ shop, customers = [], orders = [], promises = [], payments = [], pendingApprovals = 0, now, lang = "en" }) {
  if (!shop) throw new Error("buildBriefing: shop is required");
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("buildBriefing: now must be a valid Date");
  if (!LABELS[lang]) throw new Error(`buildBriefing: unsupported lang "${lang}" (use en or hi)`);
  const L = LABELS[lang];
  const today = localParts(now, shop.timezone ?? "UTC").date;
  const weekEnd = addDays(today, 6);
  const paidOrders = new Set(orders.filter((o) => o.status === "paid").map((o) => o.id));
  const byId = (list, id) => list.find((x) => x.id === id);

  const items = promises
    .filter((p) => OPEN_STATUSES.includes(p.status) && !paidOrders.has(p.orderId))
    .map((p) => ({
      promiseId: p.id,
      customerId: p.customerId,
      name: byId(customers, p.customerId)?.name ?? p.customerId,
      orderId: p.orderId,
      amountMinor: toMinor(p.amountUsd),
      promisedBy: p.promisedBy,
    }));

  const dueToday = items.filter((i) => i.promisedBy === today);
  const overdue = items.filter((i) => i.promisedBy < today);
  const expectedWeekMinor = sum(items.filter((i) => i.promisedBy >= today && i.promisedBy <= weekEnd));
  const pending = Array.isArray(pendingApprovals) ? pendingApprovals.length : Number(pendingApprovals) || 0;

  const cur = shop.currency;
  const line = (i) => `  - ${i.name}, ${i.orderId}, ${fmtMoney(i.amountMinor, cur)} (promised ${i.promisedBy})`;
  const section = (label, list, zeroWord) => {
    const total = fmtMoney(sum(list), cur);
    if (list.length === 0) return `${label}: 0 (total ${total}) - ${zeroWord}`;
    return [`${label}: ${list.length} (total ${total})`, ...list.map(line)].join("\n");
  };
  const pendingLine = pending === 0 ? `${L.pending}: 0 - ${L.pendingZero}` : `${L.pending}: ${pending}`;
  const text = [
    section(L.due, dueToday, L.zero),
    section(L.overdue, overdue, L.zero),
    pendingLine,
    `${L.week}: ${fmtMoney(expectedWeekMinor, cur)}`,
  ].join("\n");

  return { dueToday, overdue, pendingApprovals: pending, expectedWeekMinor, text };
}
