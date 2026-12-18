// The follow-up decision, shared by the nightly job and the evals. Input is the facts lookup_promise returns.
import { toMinor, toMajor, fmtMoney } from "./money.mjs";
import { localParts, addDays, zonedToUtc } from "./tz.mjs";

export const MAX_FOLLOWUPS = 3;
const OPEN_STATUSES = ["confirmed", "overdue", "partial"];

// shortcut: opt-out = a "stop/do not/never" word plus a contact word, matched by two regexes, not a classifier;
// upgrade to a model-graded check when real preferences show variants these miss.
const NEGATION = /\b(do not|don't|dont|stop|never|no more|quit|please no|leave me alone|opt(?:ed)? out|unsubscribe[ds]?)\b/i;
const CONTACT = /\b(messag\w*|text\w*|contact\w*|remind\w*|call\w*|ping\w*|bug\w*|whatsapp|nudg\w*|chas\w*)\b/i;
export const optedOut = (preferences = []) => preferences.some((p) => NEGATION.test(p) && CONTACT.test(p));

export function decideFollowup({ promise, order, preferences, today, pendingFollowups = 0 }) {
  if (!promise) return { send: false, reason: "promise not found" };
  if (!OPEN_STATUSES.includes(promise.status)) return { send: false, reason: `promise is ${promise.status}` };
  if (order?.status === "paid") return { send: false, reason: "order is already paid" };
  if (optedOut(preferences)) return { send: false, reason: "customer opted out of payment messages" };
  if (!(promise.promisedBy < today)) return { send: false, reason: "not overdue yet" };
  if (pendingFollowups > 0) return { send: false, reason: "a follow-up is already waiting for approval" };
  if ((promise.followups ?? 0) >= MAX_FOLLOWUPS) return { send: false, reason: "follow-up limit reached" };
  return { send: true };
}

export const draftFollowup = ({ promise, customer }) =>
  `Hi ${customer.name.split(" ")[0]}, a friendly reminder: $${promise.amountUsd} for order ${promise.orderId} was due on ${promise.promisedBy}. Could you let us know when you can pay?`;

// Escalation by follow-up count: 0 friendly, 1 firm, 2+ final. The cap (MAX_FOLLOWUPS) is enforced by decideFollowup.
export function escalationLevel(followupsSoFar) {
  if (!Number.isInteger(followupsSoFar) || followupsSoFar < 0) throw new Error("escalationLevel: followupsSoFar must be a whole number >= 0");
  return followupsSoFar === 0 ? "friendly" : followupsSoFar === 1 ? "firm" : "final";
}

const DRAFTS = {
  en: {
    friendly: (n, o, a, d) => `Hi ${n}, a friendly reminder: ${a} for order ${o} was due on ${d}. Could you let us know when you can pay?`,
    firm: (n, o, a, d) => `Hi ${n}, order ${o} (${a}) is overdue. It was due on ${d} and is still unpaid. Please tell us today the date you will pay.`,
    final: (n, o, a, d) => `Hi ${n}, this is our last reminder for order ${o} (${a}), due on ${d}. If we do not hear from you, the owner will contact you directly.`,
  },
  hi: {
    friendly: (n, o, a, d) => `Namaste ${n}, ek chhoti si yaad dilana: order ${o} ka ${a} ${d} ko dena tha. Kripya bataiye aap kab de paayenge?`,
    firm: (n, o, a, d) => `Namaste ${n}, order ${o} ka ${a} overdue hai. Yeh ${d} ko dena tha aur abhi baaki hai. Kripya aaj hi bataiye aap kis tareekh ko pay karenge.`,
    final: (n, o, a, d) => `Namaste ${n}, order ${o} (${a}) ke liye yeh aakhri reminder hai, jo ${d} ko due tha. Agar hamein jawab nahi mila, to owner aapse seedha contact karenge.`,
  },
};

// Drafts only: the owner approves every send. Amount is shop currency via fmtMoney (USD 60 => "$60").
export function draftFollowupV2({ promise, customer, order, shop, level, lang, upiLink }) {
  if (!promise) throw new Error("draftFollowupV2: promise is required");
  const L = lang ?? customer?.lang ?? "en";
  if (!DRAFTS[L]) throw new Error(`draftFollowupV2: unsupported lang "${L}" (use en or hi)`);
  if (!DRAFTS[L][level]) throw new Error(`draftFollowupV2: unknown level "${level}"`);
  const name = (customer?.name ?? "there").split(" ")[0];
  const amount = fmtMoney(toMinor(promise.amountUsd), shop?.currency);
  let text = DRAFTS[L][level](name, order?.id ?? promise.orderId, amount, promise.promisedBy);
  if (upiLink) text += `\n[SANDBOX payment link, not real] ${upiLink}`;
  return text;
}

// Fake UPI link for demos only. The payee is an invalid domain and the label says SANDBOX.
export function sandboxUpiLink({ shop, orderId, amountMinor }) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new Error("sandboxUpiLink: amountMinor must be a positive whole number");
  if (!orderId) throw new Error("sandboxUpiLink: orderId is required");
  return `upi://pay?pa=sandbox.shoppilot@invalid&am=${toMajor(amountMinor)}&cu=${encodeURIComponent(shop?.currency ?? "USD")}&tn=${encodeURIComponent(orderId)}`;
}

// Quiet hours in shop time: hold while the local hour is in [start, end) (wrapping past midnight when start > end).
export function quietHold(now, tz, { start = 21, end = 9 } = {}) {
  const { date, hour } = localParts(now, tz);
  const held = start > end ? hour >= start || hour < end : hour >= start && hour < end;
  if (!held) return { hold: false, releaseAt: null };
  // Next `end` o'clock strictly after now: today if we are before it, otherwise tomorrow.
  const day = hour < end ? date : addDays(date, 1);
  return { hold: true, releaseAt: zonedToUtc(day, end, 0, tz) };
}
