// Item 7: state files and directories are private, writes are atomic, and concurrent writers from several processes lose nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { jsonFile, jsonl } from "../src/store.mjs";

const STORE_URL = pathToFileURL(fileURLToPath(new URL("../src/store.mjs", import.meta.url))).href;
const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const mode = (p) => statSync(p).mode & 0o777;

// Runs one child node process; resolves with { code, stderr }.
function runChild(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

test("store dirs are 0700 and files 0600, with no .tmp left behind", () => {
  const root = mkdtempSync(join(tmpdir(), "shoppilot-sec-store-"));
  try {
    const dir = join(root, "state", "nested");
    const file = jsonFile(join(dir, "a.json"), { n: 0 });
    file.write({ n: 1 });
    file.update((v) => { v.n++; });
    const log = jsonl(join(dir, "b.jsonl"));
    log.append({ ok: true });
    log.append({ ok: false });

    assert.equal(mode(join(root, "state")), 0o700);
    assert.equal(mode(dir), 0o700);
    assert.equal(mode(join(dir, "a.json")), 0o600);
    assert.equal(mode(join(dir, "b.jsonl")), 0o600);
    assert.equal(file.read().n, 2);
    const leftovers = readdirSync(dir).filter((f) => f.endsWith(".tmp") || f.endsWith(".lock"));
    assert.deepEqual(leftovers, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("three processes doing update and append concurrently lose no writes", async () => {
  const root = mkdtempSync(join(tmpdir(), "shoppilot-sec-xproc-"));
  try {
    const json = join(root, "counter.json");
    const lines = join(root, "rows.jsonl");
    const script = `
      const { jsonFile, jsonl } = await import(${JSON.stringify(STORE_URL)});
      const f = jsonFile(${JSON.stringify(json)}, { n: 0 });
      const l = jsonl(${JSON.stringify(lines)});
      for (let i = 0; i < 30; i++) {
        f.update((v) => { v.n++; });
        l.append({ pid: process.pid, i });
      }`;
    const results = await Promise.all([runChild(script), runChild(script), runChild(script)]);
    for (const r of results) assert.equal(r.code, 0, r.stderr);

    assert.equal(jsonFile(json, { n: 0 }).read().n, 90);
    const rows = readFileSync(lines, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(rows.length, 90);
    assert.equal(new Set(rows.map((r) => `${r.pid}:${r.i}`)).size, 90);
    assert.equal(mode(json), 0o600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("two app processes adding inbox items concurrently keep every id unique", async () => {
  const root = mkdtempSync(join(tmpdir(), "shoppilot-sec-app-"));
  try {
    const script = `
      const { createApp } = await import(${JSON.stringify(pathToFileURL(join(APP_ROOT, "src/app.mjs")).href)});
      const app = createApp({ dir: ${JSON.stringify(root)} });
      for (let i = 0; i < 20; i++) app.inbox.add({ kind: "followup", summary: "x", payload: { tag: process.pid + ":" + i } });`;
    const results = await Promise.all([runChild(script), runChild(script)]);
    for (const r of results) assert.equal(r.code, 0, r.stderr);

    const items = createApp({ dir: root }).inbox.list();
    assert.equal(items.length, 40, "no item lost");
    assert.equal(new Set(items.map((i) => i.id)).size, 40, "ids unique");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(".gitignore keeps .state/, .env and *.log", () => {
  const lines = readFileSync(join(REPO_ROOT, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  for (const pattern of [".state/", ".env", "*.log"]) assert.ok(lines.includes(pattern), `missing ${pattern}`);
  assert.ok(existsSync(join(REPO_ROOT, ".gitignore")));
});
