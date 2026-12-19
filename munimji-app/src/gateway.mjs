// Pairing gate (cookbook 65, WhatsApp flavour): owners are linked at seed time; anyone else gets a one-time code
// and the agent does not run until the owner approves it. Approved customers are linked to their customer id.
import { join } from "node:path";
import { createFsIdentityStore, createFsPairingStore, createGatewayRunner, createPairingGate } from "@omega/gateway";
import { think } from "./brain.mjs";
import { validateText } from "./security/limits.mjs";

export function createGateway(app) {
  const env = { OMEGA_HOME: join(app.dir, "gateway") };
  const identity = createFsIdentityStore(env);
  const pairing = createFsPairingStore(env);
  const gate = createPairingGate({
    identity, pairing,
    challengeMessage: (code) => `Hi! I don't know this number yet. Your pairing code is ${code}. Ask the shop owner to approve it, then message me again.`
  });
  const brain = {
    async runTurn({ sessionKey, source, accountId }) {
      throw new Error("replaced below");
    }
  };
  brain.runTurn = async ({ sessionKey, accountId, text }) => {
    const [role, id] = String(accountId ?? "").split(":");
    if (role !== "owner" && role !== "customer") return "Not authorised.";
    try { validateText(text); } catch (e) { return `I can't read that message (${e.message}). Please send a shorter plain-text message.`; }
    return think(app, { role, customerId: role === "customer" ? id : undefined, shopId: role === "owner" ? id : undefined, text, sessionId: sessionKey });
  };
  const runner = createGatewayRunner({ brain, gate });
  let n = 0, fails = []; // wrong-code attempts in the last 15 minutes (real time: pairing codes expire on the real clock)
  return {
    identity, pairing, runner,
    linkOwners() {
      for (const s of app.data().shops) identity.link({ platform: app.channel.platform, platformUserId: s.ownerPhone, accountId: `owner:${s.id}`, userName: s.name });
    },
    // Offline inbound: same runner the WhatsApp webhook uses.
    async receive(userId, text) {
      const result = await runner.handle({ source: { platform: app.channel.platform, chatId: userId, userId, chatType: "dm" }, text, messageId: `m-${Date.now()}-${++n}` });
      if (result.reply) await app.channel.send(userId, result.reply);
      return result;
    },
    approvePairing(code, customerRef) {
      const t = Date.now();
      fails = fails.filter((x) => t - x < 15 * 60 * 1000);
      if (fails.length >= 5) throw new Error("too many wrong pairing codes; wait 15 minutes and try again");
      const claim = pairing.claim(code);
      if (!claim.ok) { fails.push(t); throw new Error(`pairing code ${claim.reason}`); }
      const { platform, platformUserId } = claim.record;
      const c = app.customer(customerRef ?? platformUserId);
      if (!c) throw new Error(`no customer matches ${customerRef ?? platformUserId}; pass --customer <id>`);
      identity.link({ platform, platformUserId, accountId: `customer:${c.id}`, userName: c.name });
      return c;
    }
  };
}
