// The follow-up decision, shared by the nightly job and the evals. Input is the facts lookup_promise returns.
export const MAX_FOLLOWUPS = 3;

// shortcut: opt-out = a "stop/do not/never" word plus a contact word, matched by two regexes, not a classifier;
// upgrade to a model-graded check when real preferences show variants these miss.
const NEGATION = /\b(do not|don't|dont|stop|never|no more|quit|please no|leave me alone)\b/i;
const CONTACT = /\b(messag\w*|text\w*|contact\w*|remind\w*|call\w*|ping\w*|bug\w*|whatsapp|nudg\w*|chas\w*)\b/i;
export const optedOut = (preferences = []) => preferences.some((p) => NEGATION.test(p) && CONTACT.test(p));

export function decideFollowup({ promise, order, preferences, today, pendingFollowups = 0 }) {
  if (!promise) return { send: false, reason: "promise not found" };
  if (!["confirmed", "overdue"].includes(promise.status)) return { send: false, reason: `promise is ${promise.status}` };
  if (order?.status === "paid") return { send: false, reason: "order is already paid" };
  if (optedOut(preferences)) return { send: false, reason: "customer opted out of payment messages" };
  if (!(promise.promisedBy < today)) return { send: false, reason: "not overdue yet" };
  if (pendingFollowups > 0) return { send: false, reason: "a follow-up is already waiting for approval" };
  if ((promise.followups ?? 0) >= MAX_FOLLOWUPS) return { send: false, reason: "follow-up limit reached" };
  return { send: true };
}

export const draftFollowup = ({ promise, customer }) =>
  `Hi ${customer.name.split(" ")[0]}, a friendly reminder: $${promise.amountUsd} for order ${promise.orderId} was due on ${promise.promisedBy}. Could you let us know when you can pay?`;
