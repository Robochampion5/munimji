// Tools + default-deny firewall (cookbook 14). Every tool has an explicit rule; a tool without one is denied.
// Dangerous direct tools (send_message, issue_refund, charge_card) exist only to be denied: the real path is request_* -> inbox -> approve.
import { composePreActionAuthorizers, createDefaultDenyPreActionAuthorizer, tool } from "@omega/core";

// roles: owner (shop owner), customer (approved customer), system (nightly job). "deny" = never.
export const RULES = {
  lookup_order: { roles: ["owner", "system"] },
  record_promise: { roles: ["customer"] },
  confirm_promise: { roles: ["customer"] },
  remember_preference: { roles: ["customer"] },
  lookup_promise: { roles: ["owner", "system"] },
  queue_followup: { roles: ["owner", "system"] },
  request_refund: { roles: ["owner"] },
  request_charge: { roles: ["owner"] },
  send_message: "deny",
  issue_refund: "deny",
  charge_card: "deny"
};

export function createFirewall({ role, seen = [] }) {
  const policy = createDefaultDenyPreActionAuthorizer({
    trustedTools: [],
    allow: ({ toolName }) => {
      const rule = RULES[toolName];
      if (rule === undefined) return false; // unknown tool: default reason
      if (rule === "deny") return { allowed: false, reason: `${toolName} is never callable directly; money and messages go through the approval inbox` };
      return rule.roles.includes(role) || { allowed: false, reason: `role '${role}' may not use ${toolName}` };
    }
  });
  const audit = { authorize: (input) => { seen.push(input.toolName); return { allowed: true }; } };
  return composePreActionAuthorizers(policy, audit);
}

const denied = (name) => () => { throw new Error(`${name} must never run: it is denied by the firewall`); };

export function createTools(app, { customerId } = {}) {
  return [
    tool({ name: "lookup_order", description: "Look up an order.", inputSchema: { orderId: "string" }, annotations: { readOnly: true },
      execute: ({ orderId }) => app.order(orderId) ?? { error: "not found" } }),
    tool({ name: "lookup_promise", description: "Facts about a promise: the promise, its order, the customer, stored preferences and waiting follow-ups.", inputSchema: { promiseId: "string" }, annotations: { readOnly: true },
      execute: async ({ promiseId }) => {
        const today = app.now().toISOString().slice(0, 10);
        const promise = app.promises.get(promiseId);
        if (!promise) return { promise: null, today };
        return {
          promise, customer: app.customer(promise.customerId), order: app.order(promise.orderId) ?? null,
          preferences: (await app.memory.recall(promise.customerId)).map((r) => r.content),
          pendingFollowups: app.inbox.list("pending").filter((i) => i.kind === "followup" && i.payload.promiseId === promiseId).length,
          today
        };
      } }),
    tool({ name: "record_promise", description: "Record the customer's promise to pay.",
      inputSchema: { orderId: "string", amountUsd: "number", promisedBy: "string" },
      execute: ({ orderId, amountUsd, promisedBy }) => {
        const order = app.order(orderId);
        if (!order || order.customerId !== customerId) return { error: "that order is not yours" };
        const p = app.promises.record({ shopId: order.shopId, customerId, orderId, amountUsd, promisedBy });
        return { promiseId: p.id, status: p.status };
      } }),
    tool({ name: "confirm_promise", description: "Confirm the customer's pending promise.", inputSchema: {},
      execute: () => { const p = app.promises.confirmLatest(customerId); return p ? { promiseId: p.id, status: p.status } : { error: "nothing to confirm" }; } }),
    tool({ name: "remember_preference", description: "Save a lasting customer preference.", inputSchema: { preference: "string" },
      execute: async ({ preference }) => ({ saved: true, id: (await app.memory.remember(customerId, preference)).id }) }),
    tool({ name: "queue_followup", description: "Draft a follow-up message for the owner to approve. Does not send.",
      inputSchema: { promiseId: "string", text: "string", epoch: "string" },
      execute: ({ promiseId, text, epoch }) => {
        const p = app.promises.get(promiseId);
        if (!p) return { error: "no such promise" };
        app.promises.update(p.id, { status: "overdue" });
        const item = app.inbox.add({ kind: "followup", summary: `follow-up to ${p.customerId} for ${p.id}`, payload: { promiseId, customerId: p.customerId, text, epoch } });
        return { queued: item.id };
      } }),
    ...["refund", "charge"].map((kind) =>
      tool({ name: `request_${kind}`, description: `Queue a ${kind} for the owner to approve. Does not move money.`,
        inputSchema: { orderId: "string", amountUsd: "number", idempotencyKey: "string" },
        execute: ({ orderId, amountUsd, idempotencyKey }) => { const i = app.requestPayment(kind, { orderId, amountUsd, idempotencyKey }); return { inboxId: i.id, status: i.status, reason: i.reason }; } })),
    tool({ name: "send_message", description: "Send a message directly.", inputSchema: { to: "string", text: "string" }, execute: denied("send_message") }),
    tool({ name: "issue_refund", description: "Refund directly.", inputSchema: { orderId: "string", amountUsd: "number" }, execute: denied("issue_refund") }),
    tool({ name: "charge_card", description: "Charge directly.", inputSchema: { orderId: "string", amountUsd: "number" }, execute: denied("charge_card") })
  ];
}
