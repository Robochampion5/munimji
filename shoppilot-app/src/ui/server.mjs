// Local chat simulator HTTP server. Routes only call the sim; all state lives there.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SimError } from "./errors.mjs";

export { SimError };

const PUBLIC_DIR = fileURLToPath(new URL("../../public/ui/", import.meta.url));
const MAX_BODY = 16 * 1024;
const PING_MS = 15_000;
const ID = /^[\w-]{1,40}$/;
const INBOX_STATUSES = ["pending", "held", "approved", "executed", "refused", "denied", "failed"];
const SECURITY = { "x-content-type-options": "nosniff", "cache-control": "no-store" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};

// [method, path pattern, handler(sim, { body, id, query })]
const ROUTES = [
  ["GET", "/api/health", () => ({ ok: true, mode: "local-simulator", sandbox: true })],
  ["GET", "/api/state", (sim) => sim.state()],
  ["POST", "/api/reset", (sim) => sim.reset()],
  ["POST", "/api/session/shop", (sim, { body }) => sim.setShop(bodyId(body.shopId))],
  ["POST", "/api/session/customer", (sim, { body }) => sim.setCustomer(bodyId(body.customerId))],
  ["POST", "/api/clock", (sim, { body }) => sim.setClock(clockOf(body))],
  ["GET", "/api/chat/owner", (sim) => sim.chat("owner")],
  ["GET", "/api/chat/customer", (sim) => sim.chat("customer")],
  ["POST", "/api/chat/owner", (sim, { body }) => sim.send("owner", textOf(body))],
  ["POST", "/api/chat/customer", (sim, { body }) => sim.send("customer", textOf(body))],
  ["GET", "/api/inbox", (sim, { query }) => sim.inbox(statusOf(query.get("status") ?? "open"))],
  ["POST", "/api/inbox/:id/approve", (sim, { id }) => sim.decide(id, "approve")],
  ["POST", "/api/inbox/:id/reject", (sim, { id }) => sim.decide(id, "reject")],
  ["GET", "/api/khata", (sim) => sim.khata()],
  ["POST", "/api/briefing", (sim) => sim.briefing()],
  ["POST", "/api/crash", (sim) => sim.crash()],
  ["GET", "/api/trace", (sim) => sim.traces()],
  ["GET", "/api/trace/:id", (sim, { id }) => sim.trace(id)],
  ["GET", "/api/evals", (sim) => sim.evals()],
  ["GET", "/api/runlog", (sim) => sim.runlog()],
  ["GET", "/api/script", (sim) => sim.script()],
];

export function createUiServer(sim) {
  const streams = new Set(); // stop() for each open SSE stream
  const server = http.createServer((req, res) => {
    route(sim, req, res, streams).catch((err) => fail(res, err));
  });
  // Ends SSE streams first so server.close() does not wait on them forever.
  const close = server.close;
  server.close = (...args) => {
    for (const stop of streams) stop();
    return close.apply(server, args);
  };
  return server;
}

export function startUi({ sim, port = 4173 }) {
  const server = createUiServer(sim);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function route(sim, req, res, streams) {
  const { localPort } = req.socket;
  const hosts = [`127.0.0.1:${localPort}`, `localhost:${localPort}`];
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host) || (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))) {
    return json(res, 403, { error: "forbidden host or origin" });
  }
  if (req.method === "OPTIONS") return json(res, 405, { error: "method not allowed" });

  const [pathname, qs = ""] = req.url.split("?");
  if (pathname === "/api/events" || Object.hasOwn(STATIC, pathname)) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    return pathname === "/api/events" ? events(sim, res, streams) : serveStatic(res, pathname);
  }

  const hits = ROUTES.flatMap(([method, pattern, run]) => {
    const params = matchPath(pattern, pathname);
    return params ? [{ method, run, params }] : [];
  });
  const hit = hits.find((h) => h.method === req.method);
  if (!hit) return json(res, hits.length ? 405 : 404, { error: hits.length ? "method not allowed" : "not found" });

  let body = {};
  if (hit.method === "POST") {
    const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return json(res, 415, { error: "content-type must be application/json" });
    body = parseBody(await readBody(req));
  }
  if (hit.params.id !== undefined && !ID.test(hit.params.id)) return json(res, 400, { error: "bad id" });

  const data = await hit.run(sim, { body, id: hit.params.id, query: new URLSearchParams(qs) });
  json(res, 200, data);
}

function matchPath(pattern, pathname) {
  const want = pattern.split("/");
  const got = pathname.split("/");
  if (want.length !== got.length) return null;
  const params = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i] === ":id") params.id = got[i];
    else if (want[i] !== got[i]) return null;
  }
  return params;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) return reject(new SimError(413, "body over 16 KB"));
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// An empty body counts as {} so clients may omit it on action routes.
function parseBody(buf) {
  if (buf.length === 0) return {};
  let data;
  try {
    data = JSON.parse(buf);
  } catch {
    throw new SimError(400, "invalid JSON");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new SimError(400, "body must be a JSON object");
  return data;
}

function bodyId(value) {
  if (typeof value !== "string" || !ID.test(value)) throw new SimError(400, "bad id");
  return value;
}

function textOf(body) {
  const n = typeof body.text === "string" ? [...body.text].length : 0;
  if (n < 1 || n > 500) throw new SimError(400, "text must be 1 to 500 characters");
  return body.text;
}

function clockOf(body) {
  if (typeof body.add === "string") return { add: body.add };
  if (typeof body.set === "string") return { set: body.set };
  throw new SimError(400, 'send { "add": "1h" | "1d" } or { "set": "YYYY-MM-DDTHH:mm" }');
}

function statusOf(status) {
  if (status === "open" || status === "all" || INBOX_STATUSES.includes(status)) return status;
  throw new SimError(400, "status must be open, all or an inbox status");
}

function events(sim, res, streams) {
  res.writeHead(200, { ...SECURITY, "content-type": "text/event-stream; charset=utf-8" });
  res.flushHeaders();
  const unsubscribe = sim.subscribe((ev) => res.write(`event: sim\ndata: ${JSON.stringify(ev)}\n\n`));
  const timer = setInterval(() => res.write(": ping\n\n"), PING_MS);
  timer.unref();
  let open = true;
  const stop = () => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    unsubscribe();
    streams.delete(stop);
    res.end();
  };
  streams.add(stop);
  res.on("close", stop);
}

async function serveStatic(res, pathname) {
  const [file, type] = STATIC[pathname];
  const headers = { "content-security-policy": CSP };
  try {
    reply(res, 200, await fs.promises.readFile(path.join(PUBLIC_DIR, file)), type, headers);
  } catch {
    json(res, 404, { error: "not found" }, headers);
  }
}

function reply(res, status, body, type = "application/json; charset=utf-8", headers = {}) {
  res.writeHead(status, { ...SECURITY, "content-type": type, ...headers });
  res.end(body);
}

function json(res, status, data, headers) {
  reply(res, status, JSON.stringify(data), undefined, headers);
}

function fail(res, err) {
  if (res.headersSent) return res.destroy();
  if (err instanceof SimError) return json(res, err.status, { error: err.message });
  json(res, 500, { error: "internal error" });
}
