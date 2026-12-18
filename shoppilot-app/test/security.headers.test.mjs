// Headers and origin checks on the real simulator server, and the shop-scoped inbox page (src/web.mjs).
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../src/app.mjs";
import { createInboxServer } from "../src/web.mjs";
import { startUi } from "../src/ui/server.mjs";
import { createSim } from "../src/ui/sim.mjs";

let sim, server, base, port, token;
const responses = []; // every response seen, for the token check at the end

before(async () => {
  sim = createSim({ rateLimit: null });
  ({ server, url: base } = await startUi({ sim, port: 0 }));
  port = server.address().port;
  token = server.token;
});
after(() => new Promise((r) => server.close(r)));

// Raw request with a chosen Host (fetch cannot change Host).
function raw({ method = "GET", path = "/", host = `127.0.0.1:${port}`, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const r = { status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") };
        responses.push(r);
        resolve(r);
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

const SECURITY_ROUTES = [
  ["GET", "/"],
  ["GET", "/app.js"],
  ["GET", "/styles.css"],
  ["GET", "/api/state"],
  ["GET", "/no-such-page"],
];

test("every response carries nosniff, no-referrer and no-store", async () => {
  for (const [method, path] of SECURITY_ROUTES) {
    const r = await raw({ method, path });
    assert.equal(r.headers["x-content-type-options"], "nosniff", `${path}`);
    assert.equal(r.headers["referrer-policy"], "no-referrer", `${path}`);
    assert.equal(r.headers["cache-control"], "no-store", `${path}`);
  }
  const forbidden = await raw({ path: "/", host: "evil.example" });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers["x-content-type-options"], "nosniff");
  assert.equal(forbidden.headers["cache-control"], "no-store");
});

test("static pages carry a CSP with default-src 'none' and frame-ancestors 'none'", async () => {
  for (const path of ["/", "/app.js", "/styles.css"]) {
    const r = await raw({ path });
    assert.equal(r.status, 200, path);
    const csp = r.headers["content-security-policy"];
    assert.ok(csp, `${path} has CSP`);
    assert.ok(csp.includes("default-src 'none'"), `${path} CSP: ${csp}`);
    assert.ok(csp.includes("frame-ancestors 'none'"), `${path} CSP: ${csp}`);
  }
});

test("no access-control-* header on any response", async () => {
  for (const r of responses) {
    for (const k of Object.keys(r.headers)) assert.ok(!k.startsWith("access-control-"), `header ${k}`);
  }
  const opt = await raw({ method: "OPTIONS", path: "/api/state" });
  assert.ok(!Object.keys(opt.headers).some((k) => k.startsWith("access-control-")));
});

test("the server listens on 127.0.0.1 only", () => {
  assert.equal(server.address().address, "127.0.0.1");
});

test("bad Host header is 403", async () => {
  const r = await raw({ path: "/api/state", host: "evil.example" });
  assert.equal(r.status, 403);
});

test("Origin https://evil.example is 403 (even with the right token)", async () => {
  const r = await raw({ method: "POST", path: "/api/reset", headers: { origin: "https://evil.example", "x-shoppilot-token": token, "content-type": "application/json", "content-length": 2 }, body: "{}" });
  assert.equal(r.status, 403);
});

test("the page carries a 64-hex token in the meta tag; no other response has it", async () => {
  const page = await raw({ path: "/" });
  const m = /<meta[^>]*name="shoppilot-token"[^>]*content="([0-9a-f]{64})"/.exec(page.text) ?? /content="([0-9a-f]{64})"/.exec(page.text);
  assert.ok(m, "64-hex token in meta");
  assert.equal(m[1], token);
  for (const path of ["/app.js", "/styles.css", "/api/state", "/no-such-page"]) {
    const r = await raw({ path });
    assert.ok(!r.text.includes(token), `${path} body`);
    assert.ok(!JSON.stringify(r.headers).includes(token), `${path} headers`);
  }
  const forbidden = await raw({ path: "/api/state", host: "evil.example" });
  assert.ok(!forbidden.text.includes(token));
});

test("a POST with the right token and Origin http://127.0.0.1:<port> works", async () => {
  const r = await raw({
    method: "POST", path: "/api/reset",
    headers: { origin: `http://127.0.0.1:${port}`, "x-shoppilot-token": token, "content-type": "application/json", "content-length": 2 },
    body: "{}",
  });
  assert.equal(r.status, 200, r.text);
});

test("a POST without the token is 403", async () => {
  const r = await raw({ method: "POST", path: "/api/reset", headers: { "content-type": "application/json", "content-length": 2 }, body: "{}" });
  assert.equal(r.status, 403);
});

test("inbox page lists only the given shop's pending items, and 403s a wrong Host", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shoppilot-sec-web-"));
  try {
    const app = createApp({ dir, now: () => new Date("2026-12-17T10:00:00Z") });
    app.seed();
    app.inbox.add({ kind: "refund", summary: "refund for shop one order", payload: { orderId: "ord-1", amountUsd: 1, idempotencyKey: "k-a" } });
    app.inbox.add({ kind: "refund", summary: "refund for shop two order", payload: { orderId: "ord-11", amountUsd: 1, idempotencyKey: "k-b" } });
    const inbox = createInboxServer(app, { shopId: "shop-1" });
    await new Promise((r) => inbox.listen(0, "127.0.0.1", r));
    const p = inbox.address().port;
    const get = (host) => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: p, path: "/", headers: { host } }, (res) => {
        let text = ""; res.on("data", (c) => (text += c)); res.on("end", () => resolve({ status: res.statusCode, text }));
      }).on("error", reject);
    });
    try {
      const ok = await get(`127.0.0.1:${p}`);
      assert.equal(ok.status, 200);
      assert.ok(ok.text.includes("refund for shop one order"));
      assert.ok(!ok.text.includes("refund for shop two order"), "other shop's item not listed");
      const bad = await get("evil.example");
      assert.equal(bad.status, 403);
    } finally {
      await new Promise((r) => inbox.close(r));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
