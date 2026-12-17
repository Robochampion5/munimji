// Nightly overdue job (cookbook 41 idea): decide whether tonight's run is due, run it at most once per night, and
// remember lastEpoch so a repeated or late cron firing is a no-op. Drafts go through the agent + firewall into the inbox.
import { join } from "node:path";
import { runAgent } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { createFirewall, createTools } from "./firewall.mjs";
import { jsonFile } from "./store.mjs";

const MAX_FOLLOWUPS = 3;

export async function nightly(app, { now = app.now() } = {}) {
  const epoch = now.toISOString().slice(0, 10);
  const state = jsonFile(join(app.dir, "nightly.json"), { lastEpoch: null });
  if (state.read().lastEpoch === epoch) return { epoch, skipped: true, drafted: [] };
  const drafted = [];
  for (const p of app.promises.overdue(now)) {
    const open = app.inbox.list("pending").some((i) => i.kind === "followup" && i.payload.promiseId === p.id);
    if (open || (p.followups ?? 0) >= MAX_FOLLOWUPS) continue;
    const c = app.customer(p.customerId);
    app.promises.update(p.id, { status: "overdue" });
    const text = `Hi ${c.name.split(" ")[0]}, a friendly reminder: $${p.amountUsd} for order ${p.orderId} was due on ${p.promisedBy}. Could you let us know when you can pay?`;
    const model = functionModel({
      id: "offline-drafter",
      respond: (req) => req.messages.some((m) => m.role === "tool")
        ? { content: `Drafted follow-up for ${p.id}.` }
        : { content: "", toolCalls: [{ id: "d1", name: "queue_followup", arguments: { promiseId: p.id, text, epoch } }] }
    });
    await runAgent(
      { id: "nightly-drafter", name: "Nightly drafter", instructions: "Draft a polite payment follow-up and queue it.", model: model.id, tools: createTools(app) },
      `Promise ${p.id} is overdue.`,
      { providers: [model], preActionAuthorizer: createFirewall({ role: "system" }), run: { userId: "system", sessionId: `nightly-${epoch}-${p.id}` } }
    );
    drafted.push(p.id);
  }
  state.write({ lastEpoch: epoch });
  return { epoch, skipped: false, drafted };
}
