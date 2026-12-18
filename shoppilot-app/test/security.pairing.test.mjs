// Pairing codes: an unknown phone gets a code, a code is single-use, expiry, attempt limits, and approval links
// only the chosen customer. Uses temp state dirs, a fixed injected clock and a fixed code generator.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createFsIdentityStore, createFsPairingStore } from "@omega/gateway";
import { createApp } from "../src/app.mjs";
import { createGateway } from "../src/gateway.mjs";

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), "shoppilot-sec-pair-")); });
after(() => rmSync(dir, { recursive: true, force: true }));

const codeIn = (text) => /pairing code is (\w+)/.exec(text)?.[1];

function freshApp(name) {
  const d = join(dir, name);
  const app = createApp({ dir: d, now: () => new Date("2026-12-20T04:00:00Z") });
  app.seed();
  return app;
}

test("pairing: an unknown phone gets a one-time code and no agent reply", async () => {
  const app = freshApp("unknown");
  const gw = createGateway(app);
  const r = await gw.receive("15550007777", "hello there");
  assert.equal(r.status, "challenge");
  const code = codeIn(r.reply);
  assert.match(code, /^[A-Z2-9]{6}$/, "six characters from the unambiguous alphabet");
  assert.equal(gw.identity.resolve("mock", "15550007777"), undefined, "not linked yet");
});

test("pairing: a code is single-use (the second claim fails)", async () => {
  const app = freshApp("single");
  const gw = createGateway(app);
  const code = codeIn((await gw.receive("15550008888", "hi")).reply);
  gw.approvePairing(code, "cust-1");
  assert.throws(() => gw.approvePairing(code, "cust-1"), /pairing code unknown/);
});

test("pairing: a claim is case-insensitive and tolerant of spaces, but still single-use", async () => {
  const app = freshApp("case");
  const gw = createGateway(app);
  const code = codeIn((await gw.receive("15550008899", "hi")).reply);
  gw.approvePairing(` ${code.toLowerCase()} `, "cust-2");
  assert.throws(() => gw.approvePairing(code, "cust-2"), /pairing code unknown/);
});

test("pairing: an expired code fails (injected clock, store level)", () => {
  const env = { OMEGA_HOME: join(dir, "expiry") };
  let t = 1_000_000;
  const store = createFsPairingStore(env, { now: () => t, ttlMs: 60_000, generate: () => "ABCDEF" });
  const issued = store.issue({ platform: "mock", userId: "15550001234", chatId: "15550001234" });
  t += 60_001;
  const claim = store.claim(issued.code);
  assert.equal(claim.ok, false);
  assert.equal(claim.reason, "expired");
});

test("pairing: a code is claimable before expiry and then links the right user", () => {
  const env = { OMEGA_HOME: join(dir, "ok-expiry") };
  let t = 2_000_000;
  const store = createFsPairingStore(env, { now: () => t, ttlMs: 60_000, generate: () => "QWERTY" });
  store.issue({ platform: "mock", userId: "15550005555", chatId: "15550005555" });
  t += 30_000;
  const claim = store.claim("QWERTY");
  assert.equal(claim.ok, true);
  assert.equal(claim.record.platformUserId, "15550005555");
});

test("pairing: repeated wrong codes are refused and do not reveal anything", () => {
  const app = freshApp("wrong");
  const gw = createGateway(app);
  for (let i = 0; i < 20; i++) assert.throws(() => gw.approvePairing(`ZZZZ${i % 10}Z`, "cust-1"), /pairing code unknown|too many wrong pairing codes/);
});

test("pairing: wrong-code guessing is rate limited after a few attempts", () => {
  const app = freshApp("limit");
  const gw = createGateway(app);
  let locked = false;
  for (let i = 0; i < 50; i++) {
    try { gw.approvePairing("NOPE00", "cust-1"); } catch (e) { if (/too many|locked|rate/i.test(e.message)) { locked = true; break; } }
  }
  assert.ok(locked, "after repeated wrong codes the claim is refused for a while");
});

test("pairing: approval links only the chosen customer's account, not other phones or customers", async () => {
  const app = freshApp("right");
  const gw = createGateway(app);
  const code = codeIn((await gw.receive("15550002222", "hi")).reply);
  const linked = gw.approvePairing(code, "cust-3");
  assert.equal(linked.id, "cust-3");
  assert.equal(gw.identity.resolve("mock", "15550002222"), "customer:cust-3");
  assert.equal(gw.identity.resolve("mock", "15550001001"), undefined, "a different phone stays unlinked");
  assert.equal(gw.identity.resolve("mock", "15550001003"), undefined, "a customer whose phone was not claimed stays unlinked");
});

test("pairing: approval refuses an unknown customer and leaves the code claimed", async () => {
  const app = freshApp("nocust");
  const gw = createGateway(app);
  const code = codeIn((await gw.receive("15550003333", "hi")).reply);
  assert.throws(() => gw.approvePairing(code, "cust-does-not-exist"), /no customer matches/);
  assert.equal(gw.identity.resolve("mock", "15550003333"), undefined);
});

test("pairing: the identity store is file-backed under the state dir (private files are a finding, see F-05)", () => {
  const id = createFsIdentityStore({ OMEGA_HOME: join(dir, "idfile") });
  id.link({ platform: "mock", platformUserId: "1", accountId: "customer:cust-x", userName: "X" });
  assert.equal(id.resolve("mock", "1"), "customer:cust-x");
});
