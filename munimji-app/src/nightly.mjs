// Nightly overdue job (cookbook 41 idea): decide whether tonight's run is due, run it at most once per night, and
// remember lastEpoch so a repeated or late cron firing is a no-op. For each open promise the drafter agent looks the
// facts up and decides (followup.mjs); drafts go through the firewall into the inbox, never straight to the customer.
import { join } from "node:path";
import { think } from "./brain.mjs";
import { jsonFile } from "./store.mjs";
import { briefingFor } from "./v2.mjs";

export async function nightly(app, { now = app.now() } = {}) {
  const epoch = now.toISOString().slice(0, 10);
  const state = jsonFile(join(app.dir, "nightly.json"), { lastEpoch: null });
  if (state.read().lastEpoch === epoch) return { epoch, skipped: true, drafted: [] };
  const drafted = [];
  for (const p of app.promises.all().filter((x) => ["confirmed", "overdue"].includes(x.status))) {
    const reply = await think(app, { role: "system", shopId: p.shopId, text: `Check promise ${p.id} and draft a follow-up if it needs one.`, sessionId: `nightly-${epoch}-${p.id}`, epoch });
    if (reply.startsWith("Drafted")) drafted.push(p.id);
  }
  state.write({ lastEpoch: epoch });
  // The morning briefing is built for each shop and returned; it is not sent anywhere.
  const briefings = Object.fromEntries(app.data().shops.map((s) => [s.id, briefingFor(app, s.id)]));
  return { epoch, skipped: false, drafted, briefings };
}
