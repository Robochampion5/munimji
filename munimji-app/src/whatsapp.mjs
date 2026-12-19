// WhatsApp Cloud API adapter (cookbook 63 pattern). Disabled until all four WHATSAPP_* vars are set.
// Every webhook POST is signature-checked by the gateway registry (verifyWhatsAppSignature, HMAC with the app secret) before decode.
import { createServer } from "node:http";
import {
  createGatewayWebhookRegistry,
  createWhatsAppAdapter,
  decodeWhatsAppMessages,
  verifyWhatsAppSignature,
  WHATSAPP_PLATFORM,
  whatsAppChallenge
} from "@omega/gateway";

export const WHATSAPP_VARS = ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"];
export { WHATSAPP_PLATFORM };
const MAX_WEBHOOK_BODY = 256 * 1024; // WhatsApp payloads are a few KB; refuse anything bigger before reading it all

export function createWhatsApp({ env = process.env, runner, fetch } = {}) {
  const missing = WHATSAPP_VARS.filter((v) => !env[v]);
  if (missing.length) return { enabled: false, missing };
  const adapter = createWhatsAppAdapter({ accessToken: env.WHATSAPP_ACCESS_TOKEN, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, ...(fetch ? { fetch } : {}) });
  const registry = createGatewayWebhookRegistry({ runner });
  registry.register({
    platform: WHATSAPP_PLATFORM,
    secret: env.WHATSAPP_APP_SECRET,
    verify: verifyWhatsAppSignature,
    verifyChallenge: whatsAppChallenge(env.WHATSAPP_VERIFY_TOKEN),
    decode: decodeWhatsAppMessages,
    adapter
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const reply = (r) => { res.writeHead(r.status, { "content-type": r.text !== undefined ? "text/plain" : "application/json" }); res.end(r.text ?? JSON.stringify(r.body)); };
    if (url.pathname !== "/webhook") return reply({ status: 404, body: { ok: false } });
    if (req.method === "GET") return reply(registry.handleChallenge({ platform: WHATSAPP_PLATFORM, query: (n) => url.searchParams.get(n) ?? undefined }));
    if (Number(req.headers["content-length"]) > MAX_WEBHOOK_BODY) { res.writeHead(413, { connection: "close" }).end(); return; }
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_WEBHOOK_BODY) { reply({ status: 413, body: { ok: false } }); req.destroy(); return; } chunks.push(c); }
    const header = (n) => { const v = req.headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };
    reply(await registry.handle({ platform: WHATSAPP_PLATFORM, rawBody: Buffer.concat(chunks).toString("utf8"), header }));
  });
  return { enabled: true, channel: { platform: WHATSAPP_PLATFORM, send: (to, text) => adapter.send(to, text) }, registry, server };
}
