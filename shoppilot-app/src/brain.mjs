// The offline "brain": a rule-based stand-in for the LLM (functionModel) that picks tool calls from the message.
// It runs through runAgent, so the firewall and tool schemas are exercised exactly as they would be with a real model.
import { runAgent } from "@omega/core";
import { functionModel, toolOutputs } from "@omega/core/testing";
import { createFirewall, createTools } from "./firewall.mjs";
import { decideFollowup, draftFollowup } from "./followup.mjs";

const num = (s) => Number(s);
export function plan(text, role) {
  let m;
  if (role === "customer") {
    if (/^\s*(yes|y|confirm|confirmed)\b/i.test(text)) return { name: "confirm_promise", arguments: {} };
    if ((m = /(ord-\d+)/i.exec(text)) && /pay|promise/i.test(text)) {
      const amt = /\$\s?(\d+(?:\.\d+)?)/.exec(text), date = /(\d{4}-\d{2}-\d{2})/.exec(text);
      if (amt && date) return { name: "record_promise", arguments: { orderId: m[1].toLowerCase(), amountUsd: num(amt[1]), promisedBy: date[1] } };
    }
    if (/prefer/i.test(text)) return { name: "remember_preference", arguments: { preference: text.trim() } };
  }
  if (role === "owner" && (m = /^(refund|charge)\s+(ord-\d+)\s+\$?(\d+(?:\.\d+)?)\s+(\S+)/i.exec(text.trim()))) {
    return { name: `request_${m[1].toLowerCase()}`, arguments: { orderId: m[2].toLowerCase(), amountUsd: num(m[3]), idempotencyKey: m[4] } };
  }
  return undefined;
}

const say = (name, out) => {
  if (out.error) return `Sorry: ${out.error}`;
  if (name === "record_promise") return `Noted ${out.promiseId}. Please reply YES to confirm your promise.`;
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
  if (!last) return toolCall("lookup_promise", { promiseId: /prm-\d+/i.exec(userText(request))?.[0].toLowerCase() ?? "unknown" });
  const denied = denial(last.output);
  if (denied) return { content: denied };
  if (last.name === "queue_followup") return { content: `Drafted follow-up ${last.output.queued}; waiting for owner approval.` };
  const d = decideFollowup(last.output);
  if (!d.send) return { content: `No follow-up: ${d.reason}.` };
  return toolCall("queue_followup", { promiseId: last.output.promise.id, text: draftFollowup(last.output), epoch });
}

export function respondFor(role, { epoch } = {}) {
  return (request) => {
    if (role === "system") return respondSystem(request, { epoch });
    const outs = toolOutputs(request);
    if (outs.length) {
      const o = outs.at(-1);
      return { content: denial(o.output) ?? say(o.name, o.output) };
    }
    const call = plan(userText(request), role);
    return call
      ? toolCall(call.name, call.arguments)
      : { content: role === "owner" ? "Commands: refund|charge <order> <amount> <key>." : "I can record a payment promise (e.g. \"I will pay $40 for ord-5 by 2026-12-30\") or a preference." };
  };
}

export async function think(app, { role, customerId, text, sessionId, epoch }) {
  const model = functionModel({ id: "offline-rules", respond: respondFor(role, { epoch }) });
  const result = await runAgent(
    { id: "shoppilot", name: "ShopPilot", instructions: "Help the shop and its customers. Use tools; never act directly.", model: model.id, tools: createTools(app, { customerId }) },
    text,
    { providers: [model], preActionAuthorizer: createFirewall({ role }), run: { sessionId, userId: customerId ?? role } }
  );
  return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
}
