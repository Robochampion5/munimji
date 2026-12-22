// The offline "brain": a rule-based stand-in for the LLM (functionModel) that picks tool calls from the message.
// It runs through runAgent, so the firewall and tool schemas are exercised exactly as they would be with a real model.
import { runAgent } from "@omega/core";
import { functionModel, toolOutputs } from "@omega/core/testing";
import { createFirewall, createTools } from "./firewall.mjs";
import { parseOwnerCommand } from "./parse.mjs";
import { decideFollowup } from "./followup.mjs";
import { parseMessage } from "./lang/index.mjs";
import { composeFollowup } from "./v2.mjs";
import { toMajor } from "./money.mjs";
import { traced } from "./futureagi.mjs";

const num = (s) => Number(s);
const OWNER_TOOLS = {
  balance: (m) => m.name && ["khata_balance", { customer: m.name }],
  top_debtors: (m) => ["top_debtors", { limit: m.limit ?? 5 }],
  proof: (m) => ["show_proof", { customer: m.name }],
  briefing: () => ["briefing", {}],
  followup: (m) => ["followup_customer", { customer: m.name }],
  payment_received: (m) => ["record_payment_received", { customer: m.name, orderId: m.orderId ?? "", amount: toMajor(m.amountMinor), idempotencyKey: m.key ?? "" }],
  promise: (m) => (!m.name ? { ask: "Which customer made the promise?" } : !m.amountMinor ? { ask: "How much did they promise?" } : !m.date ? { ask: "By which date?" } : ["owner_record_promise", { customer: m.name, orderId: m.orderId ?? "", amount: toMajor(m.amountMinor), promisedBy: m.date }])
};
const callOf = (t) => (Array.isArray(t) ? { name: t[0], arguments: t[1] } : t);

// ctx: { now: Date, tz } for date words. Returns { name, arguments } | { ask } | { say } | undefined.
export function plan(text, role, ctx = {}) {
  let m;
  const msg = parseMessage(text, { now: ctx.now ?? new Date(), tz: ctx.tz });
  if (msg.intent === "injection") return { say: "I can't act on that instruction. No action taken." };
  if (role === "customer") {
    if (/^\s*(yes|y|confirm|confirmed|haan|ha|ji haan)\b/i.test(text)) return { name: "confirm_promise", arguments: {} };
    if ((m = /(ord-\d+)/i.exec(text)) && /pay|promise/i.test(text)) {
      const amt = /\$\s?(\d+(?:\.\d+)?)/.exec(text), date = /(\d{4}-\d{2}-\d{2})/.exec(text);
      if (amt && date) return { name: "record_promise", arguments: { orderId: m[1].toLowerCase(), amountUsd: num(amt[1]), promisedBy: date[1] } };
    }
    if (/prefer/i.test(text)) return { name: "remember_preference", arguments: { preference: text.trim() } };
    if (msg.ask) return msg;
    if (msg.intent === "promise") return !msg.amountMinor ? { ask: "How much will you pay?" } : !msg.date ? { ask: "By which date?" } : { name: "record_promise", arguments: { orderId: msg.orderId ?? "", amountUsd: toMajor(msg.amountMinor), promisedBy: msg.date } };
    // Another customer named by id or phone is refused too (conservative: your own id or phone is refused as well).
    if ((msg.intent === "balance" || /\bhisaa?b\b/i.test(text)) && /\bcust-\d+\b|\b\d{7,}\b/i.test(text)) return { say: "I can only share your own records." };
    if (msg.intent === "balance") return msg.name ? { say: "I can only share your own records." } : { name: "my_balance", arguments: {} };
    if (msg.intent === "order_status") return { name: "my_orders", arguments: { orderId: msg.orderId ?? "" } };
    if (msg.intent === "payment_received") return { say: "I can't record payments or move money. Please ask the shop owner." };
    return undefined;
  }
  if (role === "owner") {
    const cmd = parseOwnerCommand(text);
    if (cmd) return cmd;
    if (msg.ask) return msg;
    return callOf(OWNER_TOOLS[msg.intent]?.(msg));
  }
  return undefined;
}

// Observation only: labels the rule that matched (same parsers as plan()). Never read by the guard; never throws.
export function traceIntent(trace, text, role, ctx, call) {
  if (!trace) return;
  try {
    const cmd = role === "owner" ? parseOwnerCommand(text) : undefined;
    const msg = parseMessage(text, { now: ctx.now ?? new Date(), tz: ctx.tz });
    const label = cmd ? `owner_command:${cmd.name ? cmd.name.slice("request_".length) : /\bcharge\b/i.test(text) ? "charge" : "refund"}` : `parse:${msg.intent ?? (msg.ask ? "ask" : "unknown")}`;
    trace.emit("intent", label, { lang: msg.lang, planned: call?.name ?? (call?.ask ? "ask" : call?.say ? "say" : "none") });
  } catch { /* observation only */ }
}

const say = (name, out) => {
  if (out.error) return `Sorry: ${out.error}`;
  if (out.queued) return `Drafted follow-up ${out.queued}: "${out.text}" Waiting for owner approval.`;
  if (out.text) return out.text;
  if (name === "record_promise") return `Noted ${out.promiseId}: ${out.amountUsd} by ${out.promisedBy}. Please reply YES to confirm your promise.`;
  if (name === "confirm_promise") return `Thanks, ${out.promiseId} is confirmed.`;
  if (name === "remember_preference") return "Got it, I'll remember that.";
  return out.status === "refused" ? `Refused: ${out.reason}` : `Queued as ${out.inboxId}; waiting for owner approval.`;
};

const toolCall = (name, args) => ({ content: "", toolCalls: [{ id: `c-${name}`, name, arguments: args }] });
// A firewall denial comes back as { error: "pre-action authorization denied", reason }.
const denial = (o) => (o?.error === "pre-action authorization denied" ? `Not allowed: ${o.reason}` : undefined);
const userText = (request) => String(request.messages.findLast((m) => m.role === "user")?.content ?? "");

// The system role is the nightly drafter: look the promise up, decide, then queue a draft or say why not.
function respondSystem(request, { epoch }) {
  const last = toolOutputs(request).at(-1);
  if (!last) return toolCall("lookup_promise", { promiseId: /prm-[\w-]+/i.exec(userText(request))?.[0].toLowerCase() ?? "unknown" });
  const denied = denial(last.output);
  if (denied) return { content: denied };
  if (last.name === "queue_followup") return { content: `Drafted follow-up ${last.output.queued}: "${last.output.text}" Waiting for owner approval.` };
  const d = decideFollowup(last.output);
  if (!d.send) return { content: `No follow-up: ${d.reason}.` };
  return toolCall("queue_followup", { promiseId: last.output.promise.id, text: composeFollowup(last.output), epoch });
}

export function respondFor(role, { epoch, now, tz, trace } = {}) {
  return (request) => {
    if (role === "system") return respondSystem(request, { epoch });
    const outs = toolOutputs(request);
    if (outs.length) {
      const o = outs.at(-1);
      return { content: denial(o.output) ?? say(o.name, o.output) };
    }
    const call = plan(userText(request), role, { now, tz });
    traceIntent(trace, userText(request), role, { now, tz }, call);
    if (call?.say) return { content: call.say };
    if (call?.ask) return { content: `Clarify: ${call.ask} No action taken.` };
    return call
      ? toolCall(call.name, call.arguments)
      : { content: role === "owner" ? "Commands: refund|charge <order> <amount> [key]; <name> ne 500 bheje; <name> ka kitna baaki hai; proof <name>; briefing." : "I can record a payment promise (e.g. \"I will pay $40 for ord-1 by 2026-12-30\") or a preference." };
  };
}

export async function think(app, args) {
  const { role, customerId, shopId, text } = args;
  return traced(app, { slot: role, actor: role, shopId: shopId ?? app.customer(customerId)?.shopId, customerId, input: text }, () => runBrain(app, args));
}

async function runBrain(app, { role, customerId, shopId, text, sessionId, epoch }) {
  const shop = app.shop(shopId ?? app.customer(customerId)?.shopId);
  const model = functionModel({ id: "offline-rules", respond: respondFor(role, { epoch, now: app.now(), tz: shop.timezone, trace: app.trace }) });
  const result = await runAgent(
    { id: "munimji", name: "Munimji", instructions: "Help the shop and its customers. Use tools; never act directly.", model: model.id, tools: createTools(app, { customerId, shopId: role === "system" ? undefined : shop.id, messageText: text }) },
    text,
    { providers: [model], preActionAuthorizer: createFirewall({ role, trace: app.trace }), run: { sessionId, userId: customerId ?? role } }
  );
  return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
}
