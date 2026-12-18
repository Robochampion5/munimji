// Item 10: input limits through the real server, the per-phone chat limit, and a source scan for code-execution sinks.
import assert from "node:assert/strict";
import http from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { startUi } from "../src/ui/server.mjs";
import { createSim } from "../src/ui/sim.mjs";

const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));
let sim, server, base, token;

before(async () => {
  sim = createSim({ rateLimit: null });
  ({ server, url: base } = await startUi({ sim, port: 0 }));
  token = server.token;
});
after(() => new Promise((r) => server.close(r)));

// Sends a JSON body as text, so the test controls escapes (a lone surrogate needs a \ud800 escape in the text).
const post = (path, raw) => fetch(base + path, {
  method: "POST",
  headers: { "content-type": "application/json", "x-shoppilot-token": token },
  body: raw,
});

test("message length: 2001 characters is 400, 2000 is accepted", async () => {
  const over = await post("/api/chat/customer", JSON.stringify({ text: "a".repeat(2001) }));
  assert.equal(over.status, 400);
  assert.equal((await over.json()).code, "too_long");
  const at = await post("/api/chat/customer", JSON.stringify({ text: "a".repeat(2000) }));
  assert.equal(at.status, 200);
});

test("a null byte in the text is 400", async () => {
  const r = await post("/api/chat/customer", '{"text":"hi\\u0000there"}');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "control_chars");
});

test("a lone surrogate in the text is 400", async () => {
  const r = await post("/api/chat/customer", '{"text":"bad \\ud800 end"}');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "bad_unicode");
});

test("a bidi override in the text is 400", async () => {
  const r = await post("/api/chat/customer", JSON.stringify({ text: "pay ‮ 300" }));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "bidi_override");
});

test("a 17 KB body is 413", async () => {
  const body = JSON.stringify({ text: "a".repeat(17 * 1024) });
  const status = await new Promise((resolve) => {
    const req = http.request(base + "/api/chat/customer", {
      method: "POST",
      headers: { "content-type": "application/json", "x-shoppilot-token": token, "content-length": Buffer.byteLength(body) },
    }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", (e) => resolve(`socket: ${e.code}`));
    req.end(body);
  });
  assert.equal(status, 413, `got ${status}`);
});

test("__proto__ at depth 3 is 400", async () => {
  const r = await post("/api/chat/customer", '{"a":{"b":{"__proto__":{"x":1}}}}');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "forbidden_key");
});

test("a constructor key is 400", async () => {
  const r = await post("/api/chat/customer", '{"constructor":{"prototype":{"x":1}}}');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "forbidden_key");
});

test("an id with path traversal is 400", async () => {
  const r = await post("/api/session/shop", JSON.stringify({ shopId: "../x" }));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "bad_id");
});

test("no prototype pollution happened", () => {
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test("per-phone limit: sixth message is 429 with retry-after; the other chat still works", async () => {
  const limited = createSim({ rateLimit: { limit: 5, windowMs: 60000 } });
  const s = await startUi({ sim: limited, port: 0 });
  try {
    const tok = s.server.token;
    const send = (slot, text) => fetch(`${s.url}/api/chat/${slot}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shoppilot-token": tok },
      body: JSON.stringify({ text }),
    });
    for (let i = 0; i < 5; i++) assert.equal((await send("customer", `hi ${i}`)).status, 200);
    const sixth = await send("customer", "hi 6");
    assert.equal(sixth.status, 429);
    assert.ok(Number(sixth.headers.get("retry-after")) >= 1, "retry-after header");
    assert.equal((await send("owner", "briefing")).status, 200, "owner phone has its own bucket");
  } finally {
    await new Promise((r) => s.server.close(r));
  }
});

// Scan of src/ and public/: no code-execution sinks, and child_process only in the two files that need it.
// exec( is matched only as a free call: RegExp#exec (re.exec(s)) is a method call and is not a shell.
const SINKS = [/\beval\(/, /new Function\b/, /\bvm\.runIn/, /(^|[^.\w])exec\(/, /execSync\(/, /shell:\s*true/];
const TEXT_EXT = /\.(mjs|js|cjs|html|css|json)$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (TEXT_EXT.test(name)) out.push(p);
  }
  return out;
}

test("source scan: no eval, Function, vm, exec or shell in src/ or public/", () => {
  const files = [...walk(join(APP_ROOT, "src")), ...walk(join(APP_ROOT, "public"))];
  const hits = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const sink of SINKS) if (sink.test(text)) hits.push(`${relative(APP_ROOT, f)}: ${sink}`);
  }
  assert.deepEqual(hits, [], `sinks found:\n${hits.join("\n")}`);
});

test("source scan: child_process is imported only by src/ui/sim.mjs and src/demo.mjs", () => {
  const files = walk(join(APP_ROOT, "src"));
  const users = files.filter((f) => /from\s+["']node:child_process["']|require\(["']child_process["']\)|from\s+["']child_process["']/.test(readFileSync(f, "utf8")))
    .map((f) => relative(APP_ROOT, f)).sort();
  console.log(`child_process imported by: ${users.join(", ")}`);
  assert.deepEqual(users, ["src/demo.mjs", "src/ui/sim.mjs"]);
  // Every spawn call uses an array argv and no shell.
  for (const f of users) assert.ok(!/shell\s*:\s*true/.test(readFileSync(join(APP_ROOT, f), "utf8")));
});
