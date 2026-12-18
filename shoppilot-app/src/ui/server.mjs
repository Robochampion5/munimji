// Local chat simulator HTTP server. Routes only call the sim; all state lives there.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SimError } from "./errors.mjs";
import { SecError } from "../security/errors.mjs";
import { parseJsonBody, validateId, validateText } from "../security/limits.mjs";
import { createRateLimiter } from "../security/ratelimit.mjs";

export { SimError };

const PUBLIC_DIR = fileURLToPath(new URL("../../public/ui/", import.meta.url));
const MAX_BODY = 16 * 1024;
const PING_MS = 15_000;
const INBOX_STATUSES = ["pending", "held", "approved", "executed", "refused", "denied", "failed"];
const SECURITY = { "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" };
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
  ["POST", "/api/session/shop", (sim, { body }) => sim.setShop(validateId(body.shopId, "shopId"))],
  ["POST", "/api/session/customer", (sim, { body }) => sim.setCustomer(validateId(body.customerId, "customerId"))],
  ["POST", "/api/clock", (sim, { body }) => sim.setClock(clockOf(body))],
  ["GET", "/api/chat/owner", (sim) => sim.chat("owner")],
  ["GET", "/api/chat/customer", (sim) => sim.chat("customer")],
  ["POST", "/api/chat/owner", (sim, { body }) => sim.send("owner", validateText(body.text))],
  ["POST", "/api/chat/customer", (sim, { body }) => sim.send("customer", validateText(body.text))],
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
  ["POST", "/api/runlog", (sim) => sim.rerunRunlog()],
  ["POST", "/api/customer/erase", (sim, { body }) => sim.erase(validateId(body.customerId, "customerId"))],
  ["GET", "/api/script", (sim) => sim.script()],
];

// Options: token (fixed token for tests), limiter (per-IP limiter for POSTs; default 120 a minute).
export function createUiServer(sim, { token = crypto.randomBytes(32).toString("hex"), limiter = createRateLimiter({ limit: 120, windowMs: 60000 }) } = {}) {
  const streams = new Set(); // stop() for each open SSE stream
  const ctx = { token, limiter };
  const server = http.createServer((req, res) => {
    route(sim, req, res, streams, ctx).catch((err) => fail(req, res, err));
  });
  // Ends SSE streams first so server.close() does not wait on them forever.
  const close = server.close;
  server.close = (...args) => {
    for (const stop of streams) stop();
    return close.apply(server, args);
  };
  server.token = token; // for tests only: the page gets it from GET / and nowhere else
  return server;
}

export function startUi({ sim, port = 4173, token }) {
  const server = createUiServer(sim, { token });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function route(sim, req, res, streams, ctx) {
  const { localPort } = req.socket;
  const hosts = [`127.0.0.1:${localPort}`, `localhost:${localPort}`];
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host) || (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))) {
    return json(res, 403, { error: "forbidden host or origin" });
  }
  if (req.method === "OPTIONS") return json(res, 405, { error: "method not allowed" });
  if (req.method === "POST") {
    if (!tokenOk(req.headers["x-shoppilot-token"], ctx.token)) return json(res, 403, { error: "missing or wrong token" });
    const rl = ctx.limiter.take(req.socket.remoteAddress ?? "unknown");
    if (!rl.ok) return json(res, 429, { error: "too many requests", code: "rate_limited" }, retryAfter(rl.retryAfterMs));
  }

  const [pathname, qs = ""] = req.url.split("?");
  if (pathname === "/api/events" || Object.hasOwn(STATIC, pathname)) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    return pathname === "/api/events" ? events(sim, res, streams) : serveStatic(res, pathname, ctx.token);
  }

  const hits = ROUTES.flatMap(([method, pattern, run]) => {
    const params = matchPath(pattern, pathname);
    return params ? [{ method, run, params }] : [];
  });
  const hit = hits.find((h) => h.method === req.method);
  if (!hit) return json(res, hits.length ? 405 : 404, { error: hits.length ? "method not allowed" : "not found" });
  if (hit.params.id !== undefined) validateId(hit.params.id);

  let body = {};
  if (hit.method === "POST") {
    const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return json(res, 415, { error: "content-type must be application/json" });
    body = parseJsonBody(await readBody(req));
  }

  const data = await hit.run(sim, { body, id: hit.params.id, query: new URLSearchParams(qs) });
  json(res, 200, data);
}

// Constant time compare; a length mismatch is answered without calling timingSafeEqual (which throws).
function tokenOk(got, want) {
  if (typeof got !== "string") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function retryAfter(ms) {
  return { "retry-after": String(Math.ceil(ms / 1000)) };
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

// Stops reading at the cap; fail() answers 413 and closes the socket.
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.pause();
        return reject(new SecError(413, "body_too_large", "body over 16 KB"));
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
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

async function serveStatic(res, pathname, token) {
  const [file, type] = STATIC[pathname];
  const headers = { "content-security-policy": CSP };
  try {
    let body = await fs.promises.readFile(path.join(PUBLIC_DIR, file));
    if (pathname === "/") body = body.toString("utf8").replaceAll("__TOKEN__", token); // hex token: no escaping needed
    reply(res, 200, body, type, headers);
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

function fail(req, res, err) {
  if (res.headersSent) return res.destroy();
  if (err instanceof SecError && err.status === 413) {
    json(res, 413, { error: err.message, code: err.code }, { connection: "close" });
    return res.on("finish", () => req.socket.destroy()); // the rest of the body is never read
  }
  if (err instanceof SecError) return json(res, err.status, { error: err.message, code: err.code });
  if (err instanceof SimError) {
    return json(res, err.status, { error: err.message }, typeof err.retryAfterMs === "number" ? retryAfter(err.retryAfterMs) : undefined);
  }
  json(res, 500, { error: "internal error" });
}
