// Optional local TrajectDB (github.com/future-agi/trajectdb): explain a refusal, and delete a customer's traces on erasure.
// Off unless TRAJECTDB_URL is set, and only this machine is accepted. Only checked ids ever go into SQL; names and phones never do.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { validateId } from "./security/limits.mjs";

// Omega exports every run to TRAJECTDB_URL by itself, unmasked and with no shop on it, so erasure could not find those traces.
// The value is taken here and hidden from Omega. Empty, not deleted, so loading .env later cannot bring it back.
const SHELL_URL = process.env.TRAJECTDB_URL;
process.env.TRAJECTDB_URL = "";

const PAGE = 1000, CHUNK = 100;
const CONTENT = ["input.value", "output.value", "munimji.reason"]; // the span attributes that hold free text

// A setting comes from the shell or shoppilot/.env. An empty shell value wins, which turns the feature off.
export function settings(env = process.env, file = new URL("../../.env", import.meta.url)) {
  let saved = {};
  try { saved = parseEnv(readFileSync(file, "utf8")); } catch { /* no .env: offline */ }
  return (k) => env[k] ?? saved[k];
}
export const captureContent = (get) => !/^(false|0|off|no|disabled)$/i.test(get("OMEGA_FI_CAPTURE_CONTENT") ?? "");

// null = off. A bad or remote URL throws, so a typo can never send traces off this machine or look like "off".
export function trajectDbConfig(env = { ...process.env, TRAJECTDB_URL: SHELL_URL }, file) {
  const get = settings(env, file), raw = get("TRAJECTDB_URL")?.trim();
  if (!raw) return null;
  const u = URL.canParse(raw) ? new URL(raw) : null;
  if (!u || !/^https?:$/.test(u.protocol) || !["127.0.0.1", "localhost"].includes(u.hostname) || u.username || u.password || u.pathname !== "/" || u.search || u.hash) {
    throw new Error("TRAJECTDB_URL must be a local address such as http://127.0.0.1:4318 (only 127.0.0.1 or localhost is accepted)");
  }
  return { baseUrl: u.origin, path: "/v1/traces", headers: { "content-type": "application/json" }, redirect: "error", timeoutMs: 3000, content: captureContent(get), project: "munimji" };
}

async function query(db, sql, timeoutMs = 10_000) {
  let res, body;
  try {
    res = await fetch(`${db.baseUrl}/api/v1/query`, { method: "POST", headers: db.headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify({ sql }) });
    body = await res.text();
  } catch { throw new Error(`TrajectDB is not reachable at ${db.baseUrl}`); }
  let rows;
  try { rows = JSON.parse(body).rows; } catch { /* reported below */ }
  if (!res.ok || !Array.isArray(rows)) throw new Error(`TrajectDB did not answer the query (HTTP ${res.status})`);
  return rows;
}

const inShop = (shopId) => `session_id LIKE '${validateId(shopId, "shop id")}:%'`; // a valid id holds no quote and no LIKE wildcard
const traceIds = (ids) => {
  if (!ids.every((id) => /^[0-9a-f]{32}$/.test(id))) throw new Error("TrajectDB returned an invalid trace id");
  return `trace_id IN (${ids.map((id) => `'${id}'`).join(", ")})`;
};
const chunks = (ids) => Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK));

// ---- Erase ----

// Matching runs here, not in SQL: by customer id, by the customer's own session, or by the name and phone terms purgeCustomer uses.
async function customerTraces(db, { shopId, customerId, terms }) {
  const needles = terms.filter((x) => typeof x === "string" && x.length >= 3).map((x) => x.toLowerCase());
  const found = new Set();
  for (let offset = 0; ;) {
    const rows = await query(db, `SELECT trace_id, span_id, session_id, attributes FROM spans WHERE ${inShop(shopId)} ORDER BY trace_id, span_id LIMIT ${PAGE} OFFSET ${offset}`);
    if (!rows.length) return [...found];
    offset += rows.length;
    for (const r of rows) {
      const a = r.attributes ?? {}, text = CONTENT.map((k) => a[k] ?? "").join("\n").toLowerCase();
      if (r.session_id === `${shopId}:${customerId}` || a["munimji.customerId"] === customerId || needles.some((n) => text.includes(n))) found.add(r.trace_id);
    }
  }
}

// Returns how many traces were deleted. Throws unless a second look finds none left.
export async function eraseTraces(db, { shopId, customerId, terms = [] }) {
  validateId(customerId, "customer id");
  const who = { shopId, customerId, terms }, ids = await customerTraces(db, who);
  traceIds(ids); // every id is checked before the first one is purged
  // PURGE TRACE, not DELETE: only a purge also queues the compressed copies in chunks/ for the vacuum in cleanDisk().
  for (const id of ids) await query(db, `PURGE TRACE '${id}'`);
  const left = await customerTraces(db, who);
  if (left.length) throw new Error(`${left.length} of the customer's traces are still in TrajectDB after the delete`);
  return ids.length;
}

// After eraseTraces: asks TrajectDB to drop the purged text from its files. Throws if a step fails or is put off.
// The first round clears segments/ and chunks/. The marker (a span with no customer data) makes the second flush rotate the log, which
// drops the old file from wal_archive/ and replaces pitr_base/, but only if the server runs with TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1.
// The server does not say whether that is set, so the caller must not promise more than "the cleanup ran".
export async function cleanDisk(db, writeMarker) {
  const round = async () => {
    const [flushed] = await query(db, "FLUSH", 60_000);
    if (flushed?.status !== "FLUSHED") throw new Error("the flush did not finish");
    const [vacuumed] = await query(db, "VACUUM", 60_000);
    if (!["reclaimed_local", "not_needed"].includes(vacuumed?.merkle_reclaim)) throw new Error(`the vacuum was put off (${vacuumed?.merkle_reclaim ?? "no status"})`);
  };
  await round();
  await writeMarker();
  await round();
}

// ---- Explain ----

const LABELS = { orderId: "order", amountUsd: "amount", amount: "amount", idempotencyKey: "request key", customer: "customer" };
const words = (s) => String(s ?? "").replaceAll("_", " ");
const quote = (s) => (s == null ? "(text not recorded)" : `"${s}"`);
function details(json) {
  try {
    const args = Object.entries(JSON.parse(json).args ?? {}).filter(([, v]) => v !== "" && v !== null);
    return args.length ? ` (${args.map(([k, v]) => `${LABELS[k] ?? k} ${v}`).join(", ")})` : "";
  } catch { return ""; }
}
function step(s) {
  const a = s.attributes ?? {}, [kind, what] = String(s.name).split(": "), out = a["output.value"];
  const reason = a["munimji.reason"] ? ` Reason: ${a["munimji.reason"]}` : "";
  if (!s.parent_span_id) return `Message: the ${{ approval: "owner", system: "nightly job" }[a["munimji.role"]] ?? a["munimji.role"]} wrote ${quote(a["input.value"])}`;
  if (kind === "brain proposal") return `Brain proposal: use "${words(a["munimji.proposed"])}"${details(out)}`;
  if (kind === "firewall") return `Firewall: ${a["munimji.decision"]} "${words(what)}"${a["munimji.decision"] === "allowed" ? ", because this role may use it" : `.${reason}`}`;
  if (kind === "tool") return `Tool: ran "${words(what)}"${out && !/^[[{]/.test(out) ? `, result: ${out}` : ""}`;
  if (kind === "guard") return `Guard: ${a["munimji.decision"]} "${words(what)}".${reason || (a["munimji.decision"] === "refused" ? " No reason was recorded." : "")}`;
  return `${kind[0].toUpperCase()}${kind.slice(1)}: ${words(what)}`;
}

// Every refusal of one order in one shop, as plain text. Without a shop it answers only when a single shop has refusals for the order.
export async function explainOrder(db, orderId, shopId) {
  validateId(orderId, "order id");
  if (!orderId.startsWith("ord-")) throw new Error("invalid order id: it looks like ord-34");
  const scope = shopId === undefined ? "" : ` AND ${inShop(shopId)}`;
  const hits = await query(db, `SELECT trace_id, session_id FROM spans WHERE attributes['munimji.orderId'] = '${orderId}' AND attributes['munimji.decision'] = 'refused'${scope} ORDER BY start_ns`);
  if (!hits.length) return `No refusals found for ${orderId}${shopId === undefined ? "" : ` in ${shopId}`}.`;
  const shops = new Set(hits.map((h) => String(h.session_id).split(":")[0]));
  if (shops.size > 1) throw new Error(`more than one shop has refusals for ${orderId}; add --shop <shop-id>`);
  const [shop] = shops, traces = new Map(hits.map((h) => [h.trace_id, []]));
  for (const part of chunks([...traces.keys()])) {
    for (const s of await query(db, `SELECT trace_id, parent_span_id, name, start_ns, attributes FROM spans WHERE ${traceIds(part)} AND ${inShop(shop)} ORDER BY start_ns`)) traces.get(s.trace_id)?.push(s);
  }
  const text = [...traces.values()].map((spans, i) => {
    const root = spans.find((s) => !s.parent_span_id), when = new Date(Number(spans[0].start_ns) / 1e6).toISOString().slice(0, 16).replace("T", " ");
    const lines = spans.map((s, n) => `  ${n + 1}. ${step(s)}`);
    if (root?.attributes?.["output.value"]) lines.push(`  Reply sent: ${quote(root.attributes["output.value"])}`);
    // One line per step: control characters in stored text must not reach the terminal.
    return [`Refusal ${i + 1} of ${traces.size} for ${orderId} in ${shop} (${when} UTC)`, ...lines].map((l) => l.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")).join("\n");
  });
  return text.join("\n\n");
}
