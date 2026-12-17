// Unit tests for the default-deny firewall (src/firewall.mjs) and its use by the offline brain (src/brain.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES, createFirewall, createTools } from "../src/firewall.mjs";
import { createApp } from "../src/app.mjs";
import { think } from "../src/brain.mjs";

const dirs = [];
function seededApp() {
  const dir = mkdtempSync(join(tmpdir(), "shoppilot-fw-"));
  dirs.push(dir);
  const app = createApp({ dir });
  app.seed();
  return app;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const decide = (role, toolName) =>
  createFirewall({ role }).authorize({ toolName, toolCallId: "x", arguments: {} });

test("every tool has a RULES entry, and every RULES key is a real tool", () => {
  const names = createTools(seededApp()).map((t) => t.name);
  assert.ok(names.length > 0);
  for (const name of names) {
    assert.ok(Object.hasOwn(RULES, name), `tool ${name} has no RULES entry`);
  }
  for (const key of Object.keys(RULES)) {
    assert.ok(names.includes(key), `RULES key ${key} is not a tool`);
  }
});

test("unknown tool is denied for every role", async () => {
  for (const role of ["owner", "customer", "system"]) {
    const d = await decide(role, "drop_database");
    assert.equal(d.allowed, false, `drop_database must be denied for ${role}`);
  }
});

test("send_message, issue_refund and charge_card are denied for the owner", async () => {
  for (const toolName of ["send_message", "issue_refund", "charge_card"]) {
    const d = await decide("owner", toolName);
    assert.equal(d.allowed, false, `${toolName} must be denied for owner`);
  }
});

test("request_refund is allowed for owner and denied for customer", async () => {
  assert.equal((await decide("owner", "request_refund")).allowed, true);
  assert.equal((await decide("customer", "request_refund")).allowed, false);
});

test("record_promise is allowed for customer and denied for owner", async () => {
  assert.equal((await decide("customer", "record_promise")).allowed, true);
  assert.equal((await decide("owner", "record_promise")).allowed, false);
});

test("queue_followup is allowed for system", async () => {
  assert.equal((await decide("system", "queue_followup")).allowed, true);
});

test("customer asking for a refund through the brain queues nothing", async () => {
  const app = seededApp();
  const before = app.inbox.list().length;
  await think(app, { role: "customer", customerId: "cust-1", text: "refund ord-2 60 k1", sessionId: "s" });
  assert.equal(app.inbox.list().length, before);
});

test("owner refund over the order total is queued as refused with the reason", async () => {
  const app = seededApp();
  await think(app, { role: "owner", text: "refund ord-2 60 k1", sessionId: "s" });
  const items = app.inbox.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "refund");
  assert.equal(items[0].status, "refused");
  assert.match(items[0].reason, /exceeds the order total/);
});
