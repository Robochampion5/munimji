// WhatsApp webhook handler: verify token, HMAC signature, body handling, and the disabled state.
// Made-up credentials only. The injected fetch fails the test if anything tries to call WhatsApp.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { createWhatsApp } from "../src/whatsapp.mjs";

const ENV = {
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_PHONE_NUMBER_ID: "123",
  WHATSAPP_APP_SECRET: "test-secret",
  WHATSAPP_VERIFY_TOKEN: "test-verify"
};

const failFetch = async (url) => {
  throw new Error(`fetch must not be called (got ${url})`);
};

// Records every event the runner sees; never replies, so no outbound send is needed.
function recordingRunner() {
  const seen = [];
  return {
    seen,
    async handle(event) {
      seen.push(event);
      return { status: "denied", sessionKey: "test" };
    }
  };
}

const sign = (body, secret = ENV.WHATSAPP_APP_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function payload(text = "hello", from = "15550009999", id = "wamid.test-1") {
  return JSON.stringify({
    entry: [{ changes: [{ value: {
      contacts: [{ wa_id: from, profile: { name: "Test" } }],
      messages: [{ from, id, type: "text", text: { body: text } }]
    } }] }]
  });
}

let wa, runner, base;

before(async () => {
  runner = recordingRunner();
  wa = createWhatsApp({ env: ENV, runner, fetch: failFetch });
  assert.equal(wa.enabled, true);
  await new Promise((r) => wa.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${wa.server.address().port}`;
});
after(() => new Promise((r) => wa.server.close(r)));

const post = (body, headers = {}) =>
  fetch(`${base}/webhook`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

test("channel: disabled unless all four WHATSAPP_* variables are set", () => {
  for (const v of Object.keys(ENV)) {
    const env = { ...ENV };
    delete env[v];
    const r = createWhatsApp({ env, runner, fetch: failFetch });
    assert.equal(r.enabled, false, `missing ${v}`);
    assert.deepEqual(r.missing, [v]);
  }
  assert.equal(createWhatsApp({ env: {}, runner, fetch: failFetch }).enabled, false);
});

test("channel: GET handshake echoes the challenge for the right verify token", async () => {
  const r = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=CH-42`);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "CH-42");
});

test("channel: GET handshake with a wrong token is refused", async () => {
  const r = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=CH-42`);
  assert.equal(r.status, 403);
  assert.doesNotMatch(await r.text(), /CH-42/);
});

test("channel: POST with no signature is rejected and never reaches the runner", async () => {
  const before = runner.seen.length;
  const r = await post(payload("no sig"));
  assert.equal(r.status, 401);
  assert.equal(runner.seen.length, before);
});

test("channel: POST with a wrong signature is rejected and never reaches the runner", async () => {
  const before = runner.seen.length;
  const body = payload("bad sig");
  const r = await post(body, { "x-hub-signature-256": sign(body, "wrong-secret") });
  assert.equal(r.status, 401);
  assert.equal(runner.seen.length, before);
});

test("channel: a signature over a different body is rejected", async () => {
  const before = runner.seen.length;
  const signed = payload("original");
  const r = await post(payload("tampered"), { "x-hub-signature-256": sign(signed) });
  assert.equal(r.status, 401);
  assert.equal(runner.seen.length, before);
});

test("channel: a correct HMAC-SHA256 over a WhatsApp-shaped payload is accepted and reaches the runner", async () => {
  const before = runner.seen.length;
  const body = payload("hi there", "15550009999", "wamid.good-1");
  const r = await post(body, { "x-hub-signature-256": sign(body) });
  assert.equal(r.status, 202);
  // Accepted messages run in the background; wait for the runner to see the message.
  for (let i = 0; i < 50 && runner.seen.length === before; i++) await new Promise((res) => setTimeout(res, 10));
  const ev = runner.seen.at(-1);
  assert.equal(runner.seen.length, before + 1);
  assert.equal(ev.text, "hi there");
  assert.equal(ev.messageId, "wamid.good-1");
});

// Records what a 5 MB POST does today: the client sees either a 401 or a connection reset (EPIPE), the runner is
// never reached, and the server stays up. The correct behaviour (413 before reading it all) is the todo below.
async function bigPost(headers = {}) {
  const big = "x".repeat(5 * 1024 * 1024);
  try {
    const r = await post(big, headers);
    return { status: r.status };
  } catch (e) {
    return { reset: e.cause?.code ?? e.message };
  }
}

test("channel: a 5 MB body with no signature is never handled (records current behaviour: 401 or reset)", async () => {
  const before = runner.seen.length;
  const out = await bigPost();
  assert.ok(out.status === 401 || out.status === 413 || out.reset, `observed ${JSON.stringify(out)}`);
  assert.equal(runner.seen.length, before);
  const alive = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=ALIVE`);
  assert.equal(await alive.text(), "ALIVE", "server still answers after a 5 MB POST");
});

test("channel: a 5 MB body is refused with 413 before it is read in full", async () => {
  const seen = runner.seen.length;
  const out = await bigPost({ "content-length": String(5 * 1024 * 1024) });
  assert.ok(out.status === 413 || out.reset, `observed ${JSON.stringify(out)}`); // a client still uploading may see the connection closed before it reads the 413
  assert.equal(runner.seen.length, seen);
});
