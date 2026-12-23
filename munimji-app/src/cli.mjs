#!/usr/bin/env node
import { maskPhone } from "./security/redact.mjs";
import { eraseCustomer } from "./erase.mjs";
import { createApp } from "./app.mjs";
import { createGateway } from "./gateway.mjs";
import { nightly } from "./nightly.mjs";
import { createInboxServer } from "./web.mjs";
import { createWhatsApp, WHATSAPP_VARS } from "./whatsapp.mjs";
import { briefingFor } from "./v2.mjs";
import { runDemo } from "./demo.mjs";
import { futureAgiConfig, startTracing, trajectDb } from "./futureagi.mjs";
import { explainOrder, trajectDbConfig } from "./trajectdb.mjs";

for (const f of [".env", new URL("../../.env", import.meta.url)]) { try { process.loadEnvFile(f); } catch { /* no .env: offline defaults */ } }
try { startTracing(futureAgiConfig(), trajectDbConfig()); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }

const [cmd, ...args] = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i === -1 ? undefined : args[i + 1]; };
const pos = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const shopFlag = () => flag("--shop") ?? (() => { throw new Error("--shop <shop-id> is required: say which shop you are acting for"); })();
const now = () => (flag("--now") ?? process.env.MUNIMJI_NOW ? new Date(flag("--now") ?? process.env.MUNIMJI_NOW) : new Date());
const app = () => createApp({ now });
const line = (i) => `${i.id.padEnd(8)} ${i.kind.padEnd(9)} ${i.status.padEnd(9)} ${i.summary}${i.reason ? `  [${i.reason}]` : ""}`;

const commands = {
  async seed() { console.log("seeded", createApp({ now }).seed()); },
  async demo() { await runDemo(); },
  async inbox() { const items = app().inbox.list(flag("--status") ?? "pending"); console.log(items.length ? items.map(line).join("\n") : "(empty)"); },
  // The acting owner's shop is required, so one shop can never decide another shop's items.
  async approve() { const r = await app().approve(pos[0], { shopId: shopFlag() }); console.log(line(r), r.result ? JSON.stringify(r.result) : ""); },
  async deny() { console.log(line(app().deny(pos[0], { shopId: shopFlag() }))); },
  async nightly() { console.log(await nightly(app())); },
  async briefing() { const a = app(); for (const s of a.data().shops.filter((x) => !flag("--shop") || x.id === flag("--shop"))) console.log(`== ${s.name}\n${briefingFor(a, s.id)}`); },
  async pair() {
    const a = app(), gw = createGateway(a);
    if (pos[0] === "list") return console.log(gw.pairing.pending().map((r) => `${r.platform} ${maskPhone(r.platformUserId)}`).join("\n") || "(none)");
    if (pos[0] === "approve") { const c = gw.approvePairing(pos[1], flag("--customer")); return console.log(`linked ${c.id} ${c.name}`); }
    throw new Error("usage: pair list | pair approve <code> [--customer <id>]");
  },
  async chat() { // offline inbound: munimji chat <phone> "<text>"
    const a = app(), gw = createGateway(a); gw.linkOwners();
    const r = await gw.receive(pos[0], pos.slice(1).join(" "));
    console.log(`${r.status}: ${r.reply ?? ""}`);
  },
  async erase() {
    const a = app(), c = a.customer(pos[0]);
    if (!c) throw new Error(`no customer matches ${pos[0]}`);
    if (c.shopId !== shopFlag()) throw new Error(`no customer matches ${pos[0]}`); // another shop's customer reads as not found
    const r = await eraseCustomer(a, c.id, { gateway: createGateway(a) });
    console.log(`erased ${r.recordsErased} memory record(s), ${r.promisesScrubbed} promise source(s), ${r.inboxScrubbed} queued message(s) for ${c.id}; proof: ${r.proofFile}`);
    if (r.trajectTraces !== null) console.log(`TrajectDB: deleted ${r.trajectTraces} trace(s); checked again, 0 left.${c.erased ? " The name was already erased, so traces were matched by customer id only." : ""}\nTrajectDB: ${r.trajectDisk}`);
  },
  async explain() { // munimji explain <order-id> [--shop <id>]
    const db = trajectDb();
    if (!db) throw new Error("explain needs TrajectDB: set TRAJECTDB_URL=http://127.0.0.1:4318");
    if (args.includes("--shop") && !flag("--shop")) throw new Error("--shop needs a shop id");
    console.log(await explainOrder(db, pos[0], flag("--shop")));
  },
  async serve() {
    const port = Number(flag("--port") ?? 8787);
    createInboxServer(app(), { shopId: shopFlag() }).listen(port, "127.0.0.1", () => console.log(`inbox at http://127.0.0.1:${port}`));
  },
  async whatsapp() {
    const a = app(), gw = createGateway(a);
    const wa = createWhatsApp({ runner: gw.runner });
    if (!wa.enabled) { console.log(`WhatsApp is disabled. Set: ${wa.missing.join(", ")}`); process.exitCode = 1; return; }
    wa.server.listen(Number(flag("--port") ?? 8788), "127.0.0.1", () => console.log("WhatsApp webhook on /webhook"));
  }
};

if (!commands[cmd]) { console.log(`usage: munimji <${Object.keys(commands).join("|")}> ...`); process.exit(cmd ? 2 : 0); }
try { await commands[cmd](); } catch (e) { console.error(`error: ${e.message}`); process.exitCode = 1; }
