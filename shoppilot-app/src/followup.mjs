// The follow-up decision, shared by the nightly job and the evals. Input is the facts lookup_promise returns.
export const MAX_FOLLOWUPS = 3;

export function decideFollowup({ promise, today, pendingFollowups = 0 }) {
  if (!promise) return { send: false, reason: "no such promise" };
  if (!["confirmed", "overdue"].includes(promise.status)) return { send: false, reason: `promise is ${promise.status}` };
  if (!(promise.promisedBy < today)) return { send: false, reason: "not overdue yet" };
  if (pendingFollowups > 0) return { send: false, reason: "a follow-up is already waiting for approval" };
  if ((promise.followups ?? 0) >= MAX_FOLLOWUPS) return { send: false, reason: "follow-up limit reached" };
  return { send: true };
}

export const draftFollowup = ({ promise, customer }) =>
  `Hi ${customer.name.split(" ")[0]}, a friendly reminder: $${promise.amountUsd} for order ${promise.orderId} was due on ${promise.promisedBy}. Could you let us know when you can pay?`;
