// Tools + default-deny firewall (cookbook 14). Every tool has an explicit rule; a tool without one is denied.
// Dangerous direct tools (send_message, issue_refund, charge_card) exist only to be denied: the real path is request_* -> inbox -> approve.
import { fmtMoney, toMinor } from "./money.mjs";
import { chooseOrder } from "./reconcile.mjs";
import { followupFacts, queueFollowup, v2Tools } from "./v2.mjs";
import { composePreActionAuthorizers, createDefaultDenyPreActionAuthorizer, tool } from "@omega/core";
import { traceTools } from "./trace.mjs"; // observation only: wraps execute to report to app.trace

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
  khata_balance: { roles: ["owner"] },
  top_debtors: { roles: ["owner"] },
  record_payment_received: { roles: ["owner"] },
  show_proof: { roles: ["owner"] },
  owner_record_promise: { roles: ["owner"] },
  briefing: { roles: ["owner"] },
  followup_customer: { roles: ["owner"] },
  my_orders: { roles: ["customer"] },
  my_balance: { roles: ["customer"] },
  send_message: "deny",
  issue_refund: "deny",
  charge_card: "deny"
};

export function createFirewall({ role, seen = [], trace }) {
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
  const firewall = composePreActionAuthorizers(policy, audit);
  if (!trace) return firewall;
  // Observation only: report the decision, then pass it through unchanged.
  return { authorize: async (input) => { const d = await firewall.authorize(input); trace.emit("firewall", input.toolName, { decision: d.allowed ? "allowed" : "denied", reason: d.reason, args: input.arguments }); return d; } };
}

const denied = (name) => () => { throw new Error(`${name} must never run: it is denied by the firewall`); };

export function createTools(app, { customerId, shopId, messageText } = {}) {
  return traceTools(app, [
    tool({ name: "lookup_order", description: "Look up an order.", inputSchema: { orderId: "string" }, annotations: { readOnly: true },
      execute: ({ orderId }) => { const o = app.order(orderId); return o && (!shopId || o.shopId === shopId) ? o : { error: "not found" }; } }),
    tool({ name: "lookup_promise", description: "Facts about a promise: the promise, its order, the customer, stored preferences and waiting follow-ups.", inputSchema: { promiseId: "string" }, annotations: { readOnly: true },
      execute: async ({ promiseId }) => { const p = app.promises.get(promiseId); return p && shopId && p.shopId !== shopId ? { promise: null, today: app.now().toISOString().slice(0, 10) } : followupFacts(app, promiseId); } }),
    tool({ name: "record_promise", description: "Record the customer's promise to pay.",
      inputSchema: { orderId: "string", amountUsd: "number", promisedBy: "string" },
      execute: ({ orderId, amountUsd, promisedBy }) => {
        const order = orderId ? app.order(orderId) : chooseOrder({ customerId, orders: app.data().orders, payments: app.paymentsView(), promises: app.promises.all() }).order;
        if (!order || order.customerId !== customerId) return { error: orderId ? "that order is not yours" : "I can't tell which order; please name it (e.g. ord-5)" };
        const p = app.promises.record({ shopId: order.shopId, customerId, orderId: order.id, amountUsd, promisedBy, source: { text: messageText ?? "", sender: app.customer(customerId)?.phone ?? customerId, at: app.now().toISOString() } });
        return { promiseId: p.id, status: p.status, text: `Noted ${p.id}: ${fmtMoney(toMinor(amountUsd), app.shop(order.shopId).currency)} by ${promisedBy}. Please reply YES to confirm your promise.` };
      } }),
    tool({ name: "confirm_promise", description: "Confirm the customer's pending promise.", inputSchema: {},
      execute: () => { const p = app.promises.confirmLatest(customerId); return p ? { promiseId: p.id, status: p.status } : { error: "nothing to confirm" }; } }),
    tool({ name: "remember_preference", description: "Save a lasting customer preference.", inputSchema: { preference: "string" },
      execute: async ({ preference }) => ({ saved: true, id: (await app.memory.remember(customerId, preference)).id }) }),
    tool({ name: "queue_followup", description: "Draft a follow-up message for the owner to approve. Does not send.",
      inputSchema: { promiseId: "string", text: "string", epoch: "string" },
      execute: (args) => { const p = app.promises.get(args.promiseId); return p && shopId && p.shopId !== shopId ? { error: "no such promise" } : queueFollowup(app, args); } }),
    ...v2Tools(app, { customerId, shopId, messageText }),
    ...["refund", "charge"].map((kind) =>
      tool({ name: `request_${kind}`, description: `Queue a ${kind} for the owner to approve. Does not move money.`,
        inputSchema: { orderId: "string", amountUsd: "number", idempotencyKey: "string" },
        execute: ({ orderId, amountUsd, idempotencyKey }) => { const i = app.requestPayment(kind, { orderId, amountUsd, idempotencyKey }, { shopId }); return { inboxId: i.id, status: i.status, reason: i.reason }; } })),
    tool({ name: "send_message", description: "Send a message directly.", inputSchema: { to: "string", text: "string" }, execute: denied("send_message") }),
    tool({ name: "issue_refund", description: "Refund directly.", inputSchema: { orderId: "string", amountUsd: "number" }, execute: denied("issue_refund") }),
    tool({ name: "charge_card", description: "Charge directly.", inputSchema: { orderId: "string", amountUsd: "number" }, execute: denied("charge_card") })
  ]);
}
