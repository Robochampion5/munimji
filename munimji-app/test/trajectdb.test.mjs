// Optional TrajectDB: export, explain and erase against a fake local server. Nothing here needs the real database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.mjs";
import { eraseCustomer } from "../src/erase.mjs";
import { futureAgiConfig, startTracing, tracesSent, tracingOn } from "../src/futureagi.mjs";
import { createGateway } from "../src/gateway.mjs";
import { nightly } from "../src/nightly.mjs";
import { eraseTraces, explainOrder, trajectDbConfig } from "../src/trajectdb.mjs";
import { createSim } from "../src/ui/sim.mjs";

const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
let fake, db;

// Keeps the posted spans and answers only the query shapes trajectdb.mjs sends; anything else is a 400.
async function fakeDb() {
  const f = { rows: [], sql: [], posts: 0, other: 0, delay: 0, ignoreDelete: false, flush: "FLUSHED", reclaim: "reclaimed_local", pageCap: Infinity };
  const value = (v) => v.stringValue ?? v.doubleValue;
  const answer = (sql) => {
    const ids = /trace_id IN \(([^)]*)\)/.exec(sql)?.[1].match(/[0-9a-f]{32}/g), shop = /session_id LIKE '([^']*):%'/.exec(sql)?.[1], order = /\['munimji\.orderId'\] = '([^']*)'/.exec(sql)?.[1];
    const hit = (r) => (!ids || ids.includes(r.trace_id)) && (!shop || r.session_id?.startsWith(`${shop}:`)) && (!order || (r.attributes["munimji.orderId"] === order && r.attributes["munimji.decision"] === "refused"));
    const purge = /^PURGE TRACE '([0-9a-f]{32})'$/.exec(sql)?.[1];
    if (purge) { if (!f.ignoreDelete) f.rows = f.rows.filter((r) => r.trace_id !== purge); return [{ trace_id: purge }]; }
    if (sql === "FLUSH") return [{ status: f.flush }];
    if (sql === "VACUUM") return [{ merkle_reclaim: f.reclaim }];
    if (!sql.startsWith("SELECT ")) return null;
    const by = sql.includes("ORDER BY start_ns") ? (r) => r.start_ns : (r) => r.trace_id + r.span_id;
    const rows = f.rows.filter(hit).sort((a, b) => (by(a) < by(b) ? -1 : 1)), page = /LIMIT (\d+) OFFSET (\d+)/.exec(sql);
    return page ? rows.slice(+page[2], +page[2] + Math.min(+page[1], f.pageCap)) : rows;
  };
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    await new Promise((r) => setTimeout(r, f.delay));
    if (req.url === "/v1/traces") {
      f.posts++; f.sql.push("(spans)");
      for (const s of JSON.parse(body).resourceSpans[0].scopeSpans[0].spans) {
        const attributes = Object.fromEntries(s.attributes.map((a) => [a.key, value(a.value)]));
        f.rows.unshift({ trace_id: s.traceId, span_id: s.spanId, parent_span_id: s.parentSpanId ?? null, name: s.name, start_ns: s.startTimeUnixNano, session_id: attributes["session.id"], attributes }); // newest first, so order must come from the query
      }
      return res.end("{}");
    }
    if (req.url !== "/api/v1/query") { f.other++; return res.writeHead(404).end(); }
    const { sql } = JSON.parse(body), rows = answer(sql);
    f.sql.push(sql);
    res.writeHead(rows ? 200 : 400).end(JSON.stringify(rows ? { rows } : { error: "bad query" }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  f.url = `http://127.0.0.1:${server.address().port}`;
  f.stop = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  return f;
}
beforeEach(async () => { fake = await fakeDb(); db = trajectDbConfig({ TRAJECTDB_URL: fake.url }, "/nonexistent"); });
afterEach(async () => { startTracing(null); await fake.stop(); });

function world() {
  const app = createApp({ dir: mkdtempSync(join(tmpdir(), "munimji-tdb-")), now: () => new Date("2026-12-17T10:00:00Z") });
  app.seed();
  const gw = createGateway(app);
  gw.linkOwners();
  for (const c of app.data().customers) gw.identity.link({ platform: app.channel.platform, platformUserId: c.phone, accountId: `customer:${c.id}`, userName: c.name });
  return { app, gw, owner: (shopId) => app.data().shops.find((s) => s.id === shopId).ownerPhone };
}
const orderOf = (app, shopId) => app.data().orders.find((o) => o.shopId === shopId).id;
const cli = (args, env) => new Promise((done) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, MUNIMJI_STATE: mkdtempSync(join(tmpdir(), "munimji-tdb-cli-")), FI_API_KEY: "", FI_SECRET_KEY: "", ...env } });
  let out = "", err = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; }); p.on("close", (code) => done({ code, out, err }));
});

test("off unless TRAJECTDB_URL is set; only this machine is accepted", async () => {
  assert.equal(trajectDbConfig({}, "/nonexistent"), null);
  assert.equal(trajectDbConfig({ TRAJECTDB_URL: "" }, "/nonexistent"), null);
  for (const ok of ["http://127.0.0.1:4318", "http://localhost:4318/"]) assert.ok(trajectDbConfig({ TRAJECTDB_URL: ok }, "/nonexistent"));
  for (const bad of ["http://example.com:4318", "http://127.0.0.1.evil.com", "http://localhost@evil.com", "http://u:p@localhost:4318", "http://0.0.0.0:4318", "http://192.168.1.5:4318", "http://[::1]:4318", "file:///tmp/x", "localhost:4318", "http://localhost/x", "nonsense"]) {
    assert.throws(() => trajectDbConfig({ TRAJECTDB_URL: bad }, "/nonexistent"), /only 127\.0\.0\.1 or localhost/, bad);
  }
  assert.equal(startTracing(null), false);
  const { gw, owner } = world();
  await gw.receive(owner("shop-1"), "briefing");
  assert.equal(fake.posts, 0);
});

test("exports masked spans without Future AGI keys, each step with its own start time", async () => {
  assert.equal(futureAgiConfig({}, "/nonexistent"), null);
  startTracing(null, db);
  assert.ok(tracingOn());
  const { app, gw } = world();
  await gw.receive(app.customer("cust-1").phone, "I prefer calls on 919812345678");
  await tracesSent();
  assert.equal(fake.posts, 1);
  assert.ok(!JSON.stringify(fake.rows).includes("919812345678"));
  assert.equal(new Set(fake.rows.map((r) => r.start_ns)).size, fake.rows.length);
});

test("both targets get the same spans", async (t) => {
  const fi = await fakeDb(); t.after(fi.stop);
  startTracing({ ...futureAgiConfig({ FI_API_KEY: "a", FI_SECRET_KEY: "b" }, "/nonexistent"), baseUrl: fi.url, path: "/v1/traces" }, db);
  const { gw, owner } = world();
  await gw.receive(owner("shop-1"), "briefing");
  await tracesSent();
  while (!fi.posts) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(fi.rows, fake.rows);
});

test("a dead or slow server changes neither the reply nor how long the turn takes", async (t) => {
  const err = t.mock.method(console, "error", () => {});
  const ask = async () => { const { app, gw, owner } = world(); return (await gw.receive(owner("shop-1"), `refund ${orderOf(app, "shop-1")} 999999 k`)).reply; };
  const bare = await ask();
  fake.delay = 1500;
  startTracing(null, db);
  const t0 = Date.now();
  assert.equal(await ask(), bare);
  assert.ok(Date.now() - t0 < 1000);
  await fake.stop(); await tracesSent();
  assert.equal(await ask(), bare);
  await tracesSent();
  assert.match(err.mock.calls.at(-1).arguments[0], /^TrajectDB tracing: /);
});

test("explain prints every step in order, in plain language, for one shop only", async () => {
  startTracing(null, db);
  const { app, gw, owner } = world(), ord = orderOf(app, "shop-1");
  await gw.receive(owner("shop-1"), `refund ${ord} 999999 k1`);
  await gw.receive(owner("shop-1"), `charge ${ord} 1 k2`); // queued, not a refusal
  await tracesSent();
  const text = await explainOrder(db, ord);
  assert.match(text, new RegExp(`^Refusal 1 of 1 for ${ord} in shop-1 `));
  const at = ["1. Message: the owner wrote", "2. Brain proposal: use \"request refund\" (order", "3. Firewall: allowed", "4. Tool: ran", "5. Guard: refused \"request refund\". Reason: this order"].map((s) => text.indexOf(s));
  assert.ok(at.every((x, i) => x > (at[i - 1] ?? 0)), text);
  assert.ok(!/[{}]/.test(text), text);

  await gw.receive(owner("shop-2"), `refund ${ord} 5 k3`); // another shop's owner tries the same order
  await tracesSent();
  assert.equal(await explainOrder(db, ord, "shop-1"), text);
  assert.ok(!(await explainOrder(db, ord, "shop-2")).includes("999999"));
  await assert.rejects(explainOrder(db, ord), /more than one shop .* add --shop/);
  assert.equal(await explainOrder(db, "ord-999"), "No refusals found for ord-999.");
  assert.equal(await explainOrder(db, ord, "shop-9"), `No refusals found for ${ord} in shop-9.`);
});

test("explain keeps control characters away from the terminal", async () => {
  const row = (o) => ({ trace_id: "a".repeat(32), span_id: "1", session_id: "shop-1:owner", start_ns: 1e18, ...o });
  fake.rows = [row({ parent_span_id: null, name: "owner message", attributes: { "munimji.role": "owner", "input.value": "x\u001b[2J\ny" } }), row({ parent_span_id: "1", name: "guard: request_refund", attributes: { "munimji.orderId": "ord-1", "munimji.decision": "refused" } })];
  const text = await explainOrder(db, "ord-1");
  assert.ok(!text.includes("\u001b"));
  assert.match(text, /No reason was recorded/);
});

test("bad input never reaches the database", async () => {
  const evil = ["ord-1' OR '1'='1", "ord-1; DELETE FROM spans", "ord-%", "ord_1", "", undefined, "ORD-1", "ord-1\n", "cust-1"];
  for (const x of evil) await assert.rejects(explainOrder(db, x), /invalid order id/, String(x));
  for (const x of ["shop-1' --", "%", "shop_1", ""]) {
    await assert.rejects(explainOrder(db, "ord-1", x), /invalid shop id/);
    await assert.rejects(eraseTraces(db, { shopId: x, customerId: "cust-1" }), /invalid shop id/);
  }
  await assert.rejects(eraseTraces(db, { shopId: "shop-1", customerId: "x' OR 1=1" }), /invalid customer id/);
  assert.equal(fake.sql.length, 0);
  fake.rows = [{ trace_id: "x') OR ('1'='1", span_id: "1", session_id: "shop-1:cust-1", attributes: {} }]; // a hostile id coming back
  await assert.rejects(eraseTraces(db, { shopId: "shop-1", customerId: "cust-1" }), /invalid trace id/);
  assert.ok(fake.sql.every((s) => s.startsWith("SELECT")));
});

test("erase deletes the customer's traces in their shop, by id, session and name, and nothing else", async () => {
  startTracing(null, db);
  const { app, gw, owner } = world(), c = app.customer("cust-7"), other = app.data().customers.find((x) => x.shopId !== c.shopId), first = c.name.split(" ")[0];
  await gw.receive(c.phone, "I prefer evenings");
  await gw.receive(owner(c.shopId), `proof ${first}`);
  await nightly(app);
  await gw.receive(other.phone, "I prefer mornings");
  await gw.receive(owner(other.shopId), `proof ${first}`); // the same name in another shop stays
  await tracesSent();
  assert.ok(fake.rows.every((r) => !r.session_id.startsWith("shop:")), "every trace names its shop");
  fake.pageCap = 7; // a server that returns short pages must not hide rows
  assert.ok(fake.rows.some((r) => r.session_id === `${c.shopId}:system` && JSON.stringify(r.attributes).includes(first)), "the nightly job left a trace about them");
  fake.delay = 20;
  await gw.receive(c.phone, "one last message"); // still being exported when the erase starts
  const elsewhere = () => fake.rows.filter((r) => r.session_id?.startsWith(`${other.shopId}:`)).length, before = elsewhere();

  const r = await eraseCustomer(app, c.id);
  assert.ok(r.trajectTraces >= 4, String(r.trajectTraces));
  const mine = JSON.stringify(fake.rows.filter((x) => x.session_id?.startsWith(`${c.shopId}:`)));
  assert.ok(!mine.includes(c.id + '"') && !mine.includes(first) && !mine.includes("one last message"));
  assert.ok(before > 0 && elsewhere() === before);
  assert.ok(!fake.sql.some((s) => s.includes(first) || s.includes(c.phone)), "no name or phone in SQL");
});

test("erase never reports success when rows remain or the server is down, and can be run again", async (t) => {
  t.mock.method(console, "error", () => {});
  startTracing(null, db);
  const { app, gw } = world(), c = app.customer("cust-1");
  await gw.receive(c.phone, "I prefer evenings");
  await tracesSent();
  fake.ignoreDelete = true;
  await assert.rejects(eraseCustomer(app, c.id), /cust-1 was NOT erased: 1 of the customer's traces are still in TrajectDB/);
  assert.equal(app.customer("cust-1").name, c.name);
  startTracing(null, { ...db, baseUrl: "http://127.0.0.1:1" });
  await assert.rejects(eraseCustomer(app, c.id), /NOT erased: TrajectDB is not reachable/);
  assert.equal(app.customer("cust-1").name, c.name);
  fake.ignoreDelete = false;
  startTracing(null, db);
  assert.equal((await eraseCustomer(app, c.id)).trajectTraces, 1);
  startTracing(null);
  assert.equal((await eraseCustomer(world().app, "cust-1")).trajectTraces, null); // off: as before
});

test("after the re-check, erase cleans the disk in order; the marker holds nothing about the customer", async () => {
  startTracing(null, db);
  const { app, gw } = world(), c = app.customer("cust-1");
  await gw.receive(c.phone, "I prefer evenings");
  await tracesSent();
  fake.sql.length = 0;
  const r = await eraseCustomer(app, c.id);
  assert.deepEqual(fake.sql.map((s) => s.split(" ")[0]), ["SELECT", "SELECT", "PURGE", "SELECT", "FLUSH", "VACUUM", "(spans)", "FLUSH", "VACUUM"]);
  assert.equal(fake.rows.length, 1);
  assert.deepEqual([fake.rows[0].name, fake.rows[0].attributes], ["erase cleanup marker", {}]);
  assert.match(r.trajectDisk, /only if TrajectDB was started with TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1/);
  assert.ok(!/guarantee|forensic|permanent/i.test(r.trajectDisk));
});

test("a failed or postponed cleanup says the text may still be on disk, and running erase again retries it", async () => {
  startTracing(null, db);
  const { app, gw } = world(), c = app.customer("cust-1");
  await gw.receive(c.phone, "I prefer evenings");
  await tracesSent();
  for (const bad of [{ flush: "ERROR" }, { reclaim: "deferred_busy" }, { reclaim: "paused" }, { reclaim: undefined }, { flush: null, reclaim: "x" }]) {
    Object.assign(fake, { flush: "FLUSHED", reclaim: "reclaimed_local" }, bad);
    const r = await eraseCustomer(app, c.id);
    assert.equal(r.erased, true);
    assert.match(r.trajectDisk, /^deleted, but text may still be on disk: .* Run erase again/);
    assert.ok(!/cleanup ran/.test(r.trajectDisk));
  }
  Object.assign(fake, { flush: "FLUSHED", reclaim: "not_needed" });
  assert.match((await eraseCustomer(app, c.id)).trajectDisk, /^disk cleanup ran/);
});

test("the simulator files a released reminder under its own shop, not the one being viewed", async () => {
  startTracing(null, db);
  const sim = createSim({ rateLimit: null });
  await sim.send("owner", "Amit ko yaad dila do");
  await sim.setClock({ set: "2026-12-20T21:30" });
  const [item] = (await sim.inbox()).items;
  await sim.decide(item.id, "approve");
  await sim.setShop("shop-1");
  await sim.setClock({ set: "2026-12-21T12:00" });
  await tracesSent();
  const released = fake.rows.filter((r) => /^clock moved/.test(r.attributes["input.value"] ?? ""));
  assert.deepEqual(released.map((r) => r.session_id), ["shop-in:system"]);
  await sim.setShop("shop-in");
  await sim.erase("cust-a");
  assert.ok(!JSON.stringify(fake.rows).includes("Amit"));
  fake.ignoreDelete = true;
  await sim.send("owner", "proof Rahul");
  await assert.rejects(sim.erase("cust-r"), (e) => e.status === 502 && /NOT erased/.test(e.message));
});

test("CLI demo: only our masked, shop-labelled traces arrive, none from Omega's own exporter", async () => {
  const r = await cli(["demo"], { TRAJECTDB_URL: fake.url });
  assert.equal(r.code, 0, r.err);
  assert.ok(fake.rows.length > 50);
  assert.deepEqual([...new Set(fake.rows.map((x) => String(x.session_id).split(":")[0]))].sort(), ["shop-1", "shop-2", "shop-3", "shop-in"]);
  assert.equal(fake.other, 0);
  assert.ok(!/\d{10,}/.test(JSON.stringify(fake.rows.map((x) => [x.name, x.attributes]))));
});

test("CLI: explain and erase say what happened and set the exit code", async () => {
  const off = await cli(["explain", "ord-1"], { TRAJECTDB_URL: "" });
  assert.equal(off.code, 1); assert.match(off.err, /set TRAJECTDB_URL/);
  const remote = await cli(["seed"], { TRAJECTDB_URL: "http://example.com" });
  assert.equal(remote.code, 1); assert.match(remote.err, /^error: TRAJECTDB_URL must be a local address/);
  const none = await cli(["explain", "ord-1"], { TRAJECTDB_URL: fake.url });
  assert.equal(none.code, 0); assert.equal(none.out, "No refusals found for ord-1.\n");
  const MUNIMJI_STATE = mkdtempSync(join(tmpdir(), "munimji-tdb-cli-"));
  await cli(["seed"], { MUNIMJI_STATE, TRAJECTDB_URL: "" });
  const down = await cli(["erase", "cust-1", "--shop", "shop-1"], { MUNIMJI_STATE, TRAJECTDB_URL: "http://127.0.0.1:1" });
  assert.equal(down.code, 1); assert.equal(down.out, ""); assert.match(down.err, /NOT erased: TrajectDB is not reachable/);
  const ok = await cli(["erase", "cust-1", "--shop", "shop-1"], { MUNIMJI_STATE, TRAJECTDB_URL: fake.url });
  assert.equal(ok.code, 0); assert.match(ok.out, /TrajectDB: deleted 0 trace\(s\); checked again, 0 left\.\nTrajectDB: disk cleanup ran/);
  fake.reclaim = "deferred_busy";
  assert.match((await cli(["erase", "cust-1", "--shop", "shop-1"], { MUNIMJI_STATE, TRAJECTDB_URL: fake.url })).out, /TrajectDB: deleted, but text may still be on disk/);
});
