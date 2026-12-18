import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createUiServer, startUi, SimError } from "../src/ui/server.mjs";
import { createRateLimiter } from "../src/security/ratelimit.mjs";

const PUBLIC = new URL("../public/ui/", import.meta.url);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const HTML = "<img src=x onerror=alert(1)>";
const TOKEN = "ab".repeat(32);

// Every method answers { name, args } so tests can check what the server forwarded.
function fakeSim() {
  const sim = { calls: [], listeners: new Set(), replies: {}, errors: {} };
  const names = ["state", "reset", "setShop", "setCustomer", "setClock", "chat", "send", "inbox", "decide",
    "khata", "briefing", "crash", "traces", "trace", "evals", "runlog", "rerunRunlog", "erase", "script"];
  for (const name of names) {
    sim[name] = async (...args) => {
      sim.calls.push({ name, args });
      if (sim.errors[name]) throw sim.errors[name];
      return sim.replies[name] ? sim.replies[name](...args) : { name, args };
    };
  }
  sim.subscribe = (fn) => {
    sim.listeners.add(fn);
    return () => sim.listeners.delete(fn);
  };
  sim.emit = (ev) => {
    for (const fn of sim.listeners) fn(ev);
  };
  return sim;
}

// POSTs carry the test token unless token: false. Pass token to test a wrong or missing one.
function request(port, { method = "GET", path = "/", headers = {}, body, token = TOKEN } = {}) {
  const auth = method === "POST" && token !== false ? { "x-shoppilot-token": token } : {};
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path, headers: { ...auth, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject);
    r.end(body);
  });
}

const JSON_TYPE = { "content-type": "application/json" };
const post = (port, path, obj, headers = JSON_TYPE, opts = {}) =>
  request(port, { method: "POST", path, headers, body: JSON.stringify(obj), ...opts });

async function waitFor(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const ROUTE_CASES = [
  ["GET", "/api/state", null, "state", []],
  ["POST", "/api/reset", {}, "reset", []],
  ["POST", "/api/session/shop", { shopId: "shop-in" }, "setShop", ["shop-in"]],
  ["POST", "/api/session/customer", { customerId: "cust-r" }, "setCustomer", ["cust-r"]],
  ["POST", "/api/clock", { add: "1h" }, "setClock", [{ add: "1h" }]],
  ["POST", "/api/clock", { set: "2026-12-20T21:30" }, "setClock", [{ set: "2026-12-20T21:30" }]],
  ["GET", "/api/chat/owner", null, "chat", ["owner"]],
  ["GET", "/api/chat/customer", null, "chat", ["customer"]],
  ["POST", "/api/chat/owner", { text: "briefing" }, "send", ["owner", "briefing"]],
  ["POST", "/api/chat/customer", { text: "main kal 500 bhej dunga" }, "send", ["customer", "main kal 500 bhej dunga"]],
  ["GET", "/api/inbox", null, "inbox", ["open"]],
  ["GET", "/api/inbox?status=all", null, "inbox", ["all"]],
  ["GET", "/api/inbox?status=held", null, "inbox", ["held"]],
  ["POST", "/api/inbox/inb-4/approve", {}, "decide", ["inb-4", "approve"]],
  ["POST", "/api/inbox/inb-4/reject", {}, "decide", ["inb-4", "reject"]],
  ["GET", "/api/khata", null, "khata", []],
  ["POST", "/api/briefing", {}, "briefing", []],
  ["POST", "/api/crash", {}, "crash", []],
  ["GET", "/api/trace", null, "traces", []],
  ["GET", "/api/trace/tr-7", null, "trace", ["tr-7"]],
  ["GET", "/api/evals", null, "evals", []],
  ["GET", "/api/runlog", null, "runlog", []],
  ["POST", "/api/runlog", {}, "rerunRunlog", []],
  ["POST", "/api/customer/erase", { customerId: "cust-r" }, "erase", ["cust-r"]],
  ["GET", "/api/script", null, "script", []],
];

let server;
let port;
let sim;

before(async () => {
  sim = fakeSim();
  server = createUiServer(sim, { token: TOKEN });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});

after(() => new Promise((r) => server.close(r)));

test("health answers without touching the sim", async () => {
  sim.calls.length = 0;
  const res = await request(port, { path: "/api/health" });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), { ok: true, mode: "local-simulator", sandbox: true });
  assert.equal(res.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(sim.calls.length, 0);
});

for (const [method, path, body, name, args] of ROUTE_CASES) {
  test(`${method} ${path} reaches sim.${name} and returns its body`, async () => {
    sim.calls.length = 0;
    const res = body === null
      ? await request(port, { path })
      : await post(port, path, body);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(JSON.parse(res.text), { name, args });
    assert.deepEqual(sim.calls, [{ name, args }]);
  });
}

test("extra body fields (role, shopId, phone, customerId) are never forwarded", async () => {
  sim.calls.length = 0;
  await post(port, "/api/chat/owner", { text: "hi", role: "customer", shopId: "shop-2", phone: "919800000101", customerId: "cust-p" });
  await post(port, "/api/inbox/inb-4/approve", { shopId: "shop-2", role: "owner" });
  await post(port, "/api/session/shop", { shopId: "shop-in", phone: "919800000000" });
  assert.deepEqual(sim.calls, [
    { name: "send", args: ["owner", "hi"] },
    { name: "decide", args: ["inb-4", "approve"] },
    { name: "setShop", args: ["shop-in"] },
  ]);
});

test("missing token on a POST is 403 and the body is never read or forwarded", async () => {
  sim.calls.length = 0;
  const res = await post(port, "/api/reset", {}, JSON_TYPE, { token: false });
  assert.equal(res.status, 403);
  assert.equal(res.text, '{"error":"missing or wrong token"}');
  assert.equal(sim.calls.length, 0);
});

test("wrong token on a POST is 403, same length or not", async () => {
  sim.calls.length = 0;
  for (const token of ["cd".repeat(32), "ab", "ab".repeat(33), ""]) {
    const res = await post(port, "/api/reset", {}, JSON_TYPE, { token });
    assert.equal(res.status, 403, JSON.stringify(token));
    assert.equal(res.text, '{"error":"missing or wrong token"}');
  }
  assert.equal(sim.calls.length, 0);
});

test("token in the URL or query string is ignored (403)", async () => {
  sim.calls.length = 0;
  const res = await post(port, `/api/reset?token=${TOKEN}`, {}, JSON_TYPE, { token: false });
  assert.equal(res.status, 403);
  const res2 = await post(port, `/api/reset?x-shoppilot-token=${TOKEN}`, {}, JSON_TYPE, { token: false });
  assert.equal(res2.status, 403);
  assert.equal(sim.calls.length, 0);
});

test("right token on a POST is 200; GETs need no token", async () => {
  sim.calls.length = 0;
  assert.equal((await post(port, "/api/reset", {})).status, 200);
  assert.equal((await request(port, { path: "/api/state", token: false })).status, 200);
  assert.deepEqual(sim.calls.map((c) => c.name), ["reset", "state"]);
});

test("token is never in a response except the GET / body", async () => {
  const responses = [
    await request(port, { path: "/api/health" }),
    await request(port, { path: "/api/state" }),
    await request(port, { path: "/app.js" }),
    await request(port, { path: "/styles.css" }),
    await request(port, { path: "/api/nope" }),
    await request(port, { method: "POST", path: "/api/reset", token: false }),
    await request(port, { method: "POST", path: "/api/reset", token: "wrong" }),
    await request(port, { method: "POST", path: "/api/reset?token=" + TOKEN, token: false }),
    await request(port, { method: "OPTIONS", path: "/api/state" }),
    await post(port, "/api/reset", {}, JSON_TYPE, { token: false }),
  ];
  for (const res of responses) {
    assert.ok(!res.text.includes(TOKEN));
    assert.ok(!JSON.stringify(res.headers).includes(TOKEN));
  }
  const index = await request(port, { path: "/" });
  assert.equal(index.text.split(TOKEN).length - 1, 1);
  assert.ok(index.text.includes(`<meta name="shoppilot-token" content="${TOKEN}">`));
  assert.ok(!index.text.includes("__TOKEN__"));
});

test("Host must be 127.0.0.1:<port> or localhost:<port>", async () => {
  for (const host of ["evil.test", `evil.test:${port}`, `127.0.0.1:${port + 1}`]) {
    const res = await request(port, { path: "/api/health", headers: { host } });
    assert.equal(res.status, 403, host);
  }
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
    const res = await request(port, { path: "/api/health", headers: { host } });
    assert.equal(res.status, 200, host);
  }
});

test("Origin, when present, must be the local http origin", async () => {
  const bad = ["https://evil.test", "null", `http://127.0.0.1:${port + 1}`];
  for (const origin of bad) {
    const res = await request(port, { path: "/api/state", headers: { origin } });
    assert.equal(res.status, 403, origin);
  }
  for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
    const res = await request(port, { path: "/api/state", headers: { origin } });
    assert.equal(res.status, 200, origin);
  }
});

test("no CORS headers, and security headers on every kind of response", async () => {
  const responses = [
    await request(port, { path: "/api/health" }),
    await request(port, { path: "/" }),
    await request(port, { path: "/api/health", headers: { host: "evil.test" } }),
    await request(port, { method: "OPTIONS", path: "/api/state" }),
    await request(port, { method: "POST", path: "/api/reset", headers: { "content-type": "text/plain" }, body: "{}" }),
    await request(port, { path: "/api/nope" }),
    await request(port, { path: "/api/trace/tr-99", headers: { origin: "https://evil.test" } }),
    await post(port, "/api/chat/owner", { text: "a".repeat(2001) }),
    await post(port, "/api/reset", {}, JSON_TYPE, { token: false }),
  ];
  for (const res of responses) {
    assert.deepEqual(Object.keys(res.headers).filter((k) => k.startsWith("access-control-")), []);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
  }
});

test("OPTIONS answers 405, even with preflight headers, and never CORS", async () => {
  const plain = await request(port, { method: "OPTIONS", path: "/api/state", headers: { origin: `http://127.0.0.1:${port}` } });
  assert.equal(plain.status, 405);
  const preflight = await request(port, {
    method: "OPTIONS", path: "/api/chat/owner",
    headers: { origin: `http://127.0.0.1:${port}`, "access-control-request-method": "POST" },
  });
  assert.equal(preflight.status, 405);
  for (const res of [plain, preflight]) {
    assert.deepEqual(Object.keys(res.headers).filter((k) => k.startsWith("access-control-")), []);
  }
});

test("unknown route is 404, wrong method is 405", async () => {
  assert.equal((await request(port, { path: "/api/nope" })).status, 404);
  assert.equal((await request(port, { path: "/api/reset" })).status, 405);
  assert.equal((await post(port, "/api/state", {})).status, 405);
});

test("POST without application/json is 415 and never reaches the sim", async () => {
  sim.calls.length = 0;
  assert.equal((await post(port, "/api/reset", {}, { "content-type": "text/plain" })).status, 415);
  assert.equal((await request(port, { method: "POST", path: "/api/reset", body: "{}" })).status, 415);
  assert.equal(sim.calls.length, 0);
  // Parameters after the media type are fine.
  assert.equal((await post(port, "/api/reset", {}, { "content-type": "application/json; charset=utf-8" })).status, 200);
});

test("body over 16 KB is 413 and never reaches the sim", async () => {
  sim.calls.length = 0;
  const res = await post(port, "/api/chat/owner", { text: "a".repeat(17 * 1024) });
  assert.equal(res.status, 413);
  assert.deepEqual(JSON.parse(res.text), { error: "body over 16 KB", code: "body_too_large" });
  assert.equal(sim.calls.length, 0);
});

test("body cap is enforced while streaming: chunks past 16 KB are not read", async () => {
  sim.calls.length = 0;
  const res = await new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/reset",
      headers: { ...JSON_TYPE, "x-shoppilot-token": TOKEN, "transfer-encoding": "chunked" } }, (resp) => {
      const chunks = [];
      resp.on("data", (c) => chunks.push(c));
      resp.on("end", () => resolve({ status: resp.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      resp.on("error", () => resolve({ status: resp.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", () => {}); // the server closes the socket after 413; the client may see a reset
    const chunk = "a".repeat(4096);
    let sent = 0;
    const timer = setInterval(() => {
      if (sent++ >= 64) { clearInterval(timer); r.destroy(); return; }
      r.write(chunk);
    }, 2);
    r.on("close", () => clearInterval(timer));
  });
  assert.equal(res.status, 413);
  assert.equal(JSON.parse(res.text).code, "body_too_large");
  assert.equal(sim.calls.length, 0);
});

test("invalid JSON or a non-object body is 400", async () => {
  sim.calls.length = 0;
  assert.equal((await request(port, { method: "POST", path: "/api/reset", headers: JSON_TYPE, body: "{bad" })).status, 400);
  assert.equal((await request(port, { method: "POST", path: "/api/reset", headers: JSON_TYPE, body: "[]" })).status, 400);
  assert.equal(sim.calls.length, 0);
});

test("prototype keys in a JSON body are 400 at any depth", async () => {
  sim.calls.length = 0;
  const bodies = [
    '{"text":"hi","x":{"__proto__":{"polluted":1}}}',
    '{"__proto__":{"a":1}}',
    '{"text":"hi","list":[{"constructor":{"prototype":{}}}]}',
  ];
  for (const body of bodies) {
    const res = await request(port, { method: "POST", path: "/api/chat/owner", headers: JSON_TYPE, body });
    assert.equal(res.status, 400, body);
    assert.equal(JSON.parse(res.text).code, "forbidden_key");
  }
  assert.equal(sim.calls.length, 0);
  assert.equal({}.polluted, undefined);
});

test("chat text is 1 to 2000 characters", async () => {
  sim.calls.length = 0;
  const bad = [{ text: "" }, { text: "   " }, { text: "a".repeat(2001) }, { text: 42 }, { text: ["hi"] }, {}];
  for (const body of bad) {
    assert.equal((await post(port, "/api/chat/owner", body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal(sim.calls.length, 0);
  assert.equal((await post(port, "/api/chat/owner", { text: "a".repeat(2000) })).status, 200);
  assert.equal((await post(port, "/api/chat/owner", { text: "a".repeat(1999) + "\u{1F600}" })).status, 200);
});

test("chat text with a null byte or other control character is 400", async () => {
  sim.calls.length = 0;
  for (const text of ["a\u0000b", "a\u0007b", "a\u001bb"]) {
    const res = await post(port, "/api/chat/owner", { text });
    assert.equal(res.status, 400, JSON.stringify(text));
    assert.equal(JSON.parse(res.text).code, "control_chars");
  }
  assert.equal(sim.calls.length, 0);
});

test("bad ids and bad status are 400", async () => {
  sim.calls.length = 0;
  assert.equal((await request(port, { path: "/api/trace/bad.id" })).status, 400);
  assert.equal((await request(port, { path: `/api/trace/${"a".repeat(41)}` })).status, 400);
  assert.equal((await post(port, "/api/inbox/a%20b/approve", {})).status, 400);
  assert.equal((await post(port, "/api/session/shop", { shopId: "../x" })).status, 400);
  assert.equal((await post(port, "/api/session/customer", { customerId: 7 })).status, 400);
  assert.equal((await post(port, "/api/customer/erase", { customerId: "../x" })).status, 400);
  assert.equal((await post(port, "/api/customer/erase", {})).status, 400);
  assert.equal((await request(port, { path: "/api/inbox?status=bogus" })).status, 400);
  assert.equal((await request(port, { path: "/api/inbox?status=" })).status, 400);
  assert.equal(sim.calls.length, 0);
});

test("SimError passes through with its status and message", async () => {
  sim.errors.trace = new SimError(404, "No trace tr-99");
  try {
    const res = await request(port, { path: "/api/trace/tr-99" });
    assert.equal(res.status, 404);
    assert.deepEqual(JSON.parse(res.text), { error: "No trace tr-99" });
  } finally {
    delete sim.errors.trace;
  }
});

test("SimError 429 with retryAfterMs answers retry-after in whole seconds, rounded up", async () => {
  sim.errors.send = new SimError(429, "slow down", { retryAfterMs: 3000 });
  try {
    const res = await post(port, "/api/chat/owner", { text: "hi" });
    assert.equal(res.status, 429);
    assert.equal(res.headers["retry-after"], "3");
    assert.deepEqual(JSON.parse(res.text), { error: "slow down" });
  } finally {
    delete sim.errors.send;
  }
  sim.errors.send = new SimError(429, "slow down", { retryAfterMs: 2400 });
  try {
    assert.equal((await post(port, "/api/chat/owner", { text: "hi" })).headers["retry-after"], "3");
  } finally {
    delete sim.errors.send;
  }
});

test("per-IP limiter: 3 POSTs allowed, the 4th is 429 with retry-after; GETs are not limited", async () => {
  const s = createUiServer(fakeSim(), { token: TOKEN, limiter: createRateLimiter({ limit: 3, windowMs: 60000 }) });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(p, "/api/reset", {})).status, 200, `post ${i + 1}`);
    const limited = await post(p, "/api/reset", {});
    assert.equal(limited.status, 429);
    assert.match(limited.headers["retry-after"], /^\d+$/);
    assert.equal(JSON.parse(limited.text).code, "rate_limited");
    assert.equal((await request(p, { path: "/api/state" })).status, 200);
    // A request without the token does not spend the limit, and is still 403.
    assert.equal((await post(p, "/api/reset", {}, JSON_TYPE, { token: false })).status, 403);
  } finally {
    await new Promise((r) => s.close(r));
  }
});

test("any other error is 500 with no stack or path in the body", async () => {
  sim.errors.state = new Error("secret at /Users/someone/app/src/x.mjs");
  try {
    const res = await request(port, { path: "/api/state" });
    assert.equal(res.status, 500);
    assert.equal(res.text, '{"error":"internal error"}');
  } finally {
    delete sim.errors.state;
  }
});

test("HTML-looking message text comes back byte-for-byte inside JSON", async () => {
  const payload = { messages: [{ id: "m-1", dir: "out", text: HTML, kind: "bot" }], traceId: "tr-1" };
  sim.replies.send = () => payload;
  try {
    const res = await post(port, "/api/chat/owner", { text: "hi" });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(res.text, JSON.stringify(payload));
    assert.ok(res.text.includes(HTML));
  } finally {
    delete sim.replies.send;
  }
});

test("static allow-list serves / , /app.js and /styles.css with the CSP", async () => {
  const files = [
    ["/", "index.html", "text/html; charset=utf-8"],
    ["/app.js", "app.js", "text/javascript; charset=utf-8"],
    ["/styles.css", "styles.css", "text/css; charset=utf-8"],
  ];
  for (const [urlPath, file, type] of files) {
    const res = await request(port, { path: urlPath });
    assert.equal(res.headers["content-security-policy"], CSP, urlPath);
    if (fs.existsSync(new URL(file, PUBLIC))) {
      assert.equal(res.status, 200, urlPath);
      assert.equal(res.headers["content-type"], type, urlPath);
    } else {
      assert.equal(res.status, 404, urlPath);
      assert.equal(res.headers["content-type"], "application/json; charset=utf-8");
    }
  }
});

test("static paths outside the allow-list, and traversal attempts, are 404", async () => {
  const paths = ["/index.html", "/../package.json", "/..%2fpackage.json", "/%2e%2e/package.json",
    "/public/ui/../../package.json", "/app.js/../../package.json", "/../../etc/passwd"];
  for (const p of paths) {
    const res = await request(port, { path: p });
    assert.equal(res.status, 404, p);
    assert.ok(!res.text.includes('"name"'), p);
  }
});

test("bad path probes (directory, traversal, encoded dots, null byte, odd slashes) are 404, never file content", async () => {
  const probes = ["/public/", "/public", "/../src/ui/server.mjs", "//etc/passwd", "///etc/passwd", "/%2e%2e/",
    "/%2e%2e%2fsrc%2fui%2fserver.mjs", "/%2E%2E/", "/.%2e/", "/app.js/", "/app.js%00", "/%00", "/index.html%00.js",
    "/styles.css/", "/api/health/", "/api/../api/health", "/api/%2e%2e/state", "/.env", "/..", "/./app.js"];
  for (const p of probes) {
    const res = await request(port, { path: p });
    assert.ok([404, 405].includes(res.status), `${p} got ${res.status}`);
    assert.ok(!res.text.includes("createUiServer") && !res.text.includes("root:"), p);
    assert.equal(res.headers["content-type"], "application/json; charset=utf-8", p);
  }
});

test("SSE delivers a pushed sim event and cleans up when the client leaves", async () => {
  const res = await new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/api/events" }, resolve).on("error", reject);
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /^text\/event-stream/);
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  res.setEncoding("utf8");
  const got = new Promise((resolve) => {
    let buf = "";
    res.on("data", (c) => {
      buf += c;
      if (buf.includes("\n\n")) resolve(buf);
    });
  });
  assert.equal(sim.listeners.size, 1);
  sim.emit({ seq: 1, type: "chat", slot: "owner" });
  assert.equal(await got, 'event: sim\ndata: {"seq":1,"type":"chat","slot":"owner"}\n\n');
  res.destroy();
  await waitFor(() => sim.listeners.size === 0);
});

test("server.close() ends open SSE streams so it does not hang", { timeout: 5000 }, async () => {
  const s2 = createUiServer(fakeSim());
  await new Promise((r) => s2.listen(0, "127.0.0.1", r));
  const res = await new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: s2.address().port, path: "/api/events" }, resolve).on("error", reject);
  });
  const ended = new Promise((resolve) => res.on("end", resolve));
  res.resume();
  await new Promise((r) => s2.close(r));
  await ended;
});

test("startUi listens on 127.0.0.1 only, passes the token through, and OPTIONS is 405 with no CORS", async () => {
  assert.equal(createUiServer(fakeSim()).listening, false);
  const started = await startUi({ sim, port: 0, token: TOKEN });
  try {
    assert.equal(started.server.address().address, "127.0.0.1");
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(started.server.token, TOKEN);
    const p = started.server.address().port;
    const opt = await request(p, { method: "OPTIONS", path: "/api/state", headers: { origin: `http://127.0.0.1:${p}` } });
    assert.equal(opt.status, 405);
    assert.deepEqual(Object.keys(opt.headers).filter((k) => k.startsWith("access-control-")), []);
    const denied = await request(p, { method: "OPTIONS", path: "/api/state", headers: { origin: "https://evil.test" } });
    assert.equal(denied.status, 403);
    assert.deepEqual(Object.keys(denied.headers).filter((k) => k.startsWith("access-control-")), []);
  } finally {
    await new Promise((r) => started.server.close(r));
  }
});

test("startUi without a token makes a random 64-hex-char token per server", async () => {
  const a = createUiServer(fakeSim());
  const b = createUiServer(fakeSim());
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.notEqual(a.token, b.token);
});

test("CSP is present on /", async () => {
  const res = await request(port, { path: "/" });
  assert.equal(res.headers["content-security-policy"], CSP);
});
