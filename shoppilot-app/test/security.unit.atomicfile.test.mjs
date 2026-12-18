import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { SecError } from "../src/security/errors.mjs";
import { appendLine, ensurePrivateDir, withFileLock, writeFileAtomic } from "../src/security/atomicfile.mjs";

const MODULE_URL = pathToFileURL(join(import.meta.dirname, "..", "src", "security", "atomicfile.mjs")).href;
const mode = (p) => fs.statSync(p).mode & 0o777;
const tmpFiles = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"));

function tempDir() {
  return mkdtempSync(join(tmpdir(), "s5-atomic-"));
}

test("ensurePrivateDir creates nested dirs with mode 0700", () => {
  const root = tempDir();
  const deep = join(root, "state", "erasure");
  ensurePrivateDir(deep);
  assert.equal(mode(join(root, "state")), 0o700);
  assert.equal(mode(deep), 0o700);
  ensurePrivateDir(deep); // idempotent
  assert.equal(mode(deep), 0o700);
});

test("ensurePrivateDir tightens an existing dir to 0700", () => {
  const dir = tempDir();
  fs.chmodSync(dir, 0o755);
  ensurePrivateDir(dir);
  assert.equal(mode(dir), 0o700);
});

test("writeFileAtomic writes 0600 content, leaves no .tmp file, and overwrites", () => {
  const dir = tempDir();
  const file = join(dir, "state.json");
  writeFileAtomic(file, '{"a":1}');
  assert.equal(fs.readFileSync(file, "utf8"), '{"a":1}');
  assert.equal(mode(file), 0o600);
  writeFileAtomic(file, Buffer.from('{"a":2}'));
  assert.equal(fs.readFileSync(file, "utf8"), '{"a":2}');
  assert.equal(mode(file), 0o600);
  assert.deepEqual(tmpFiles(dir), []);
});

test("writeFileAtomic removes its temp file when the write fails", () => {
  const dir = tempDir();
  const file = join(dir, "state.json");
  writeFileAtomic(file, "keep");
  assert.throws(() => writeFileAtomic(file, 42));
  assert.deepEqual(tmpFiles(dir), []);
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
});

test("appendLine appends lines with mode 0600", () => {
  const dir = tempDir();
  const file = join(dir, "log.jsonl");
  appendLine(file, '{"n":1}');
  appendLine(file, '{"n":2}');
  assert.equal(fs.readFileSync(file, "utf8"), '{"n":1}\n{"n":2}\n');
  assert.equal(mode(file), 0o600);
});

test("withFileLock returns fn result and removes the lock dir", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  assert.equal(withFileLock(file, () => 7), 7);
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("withFileLock releases the lock when fn throws", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  assert.throws(() => withFileLock(file, () => { throw new Error("boom"); }), /boom/);
  assert.equal(fs.existsSync(`${file}.lock`), false);
  assert.equal(withFileLock(file, () => "again"), "again");
});

test("withFileLock is re-entrant in the same process", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  const result = withFileLock(file, () => withFileLock(file, () => "inner"));
  assert.equal(result, "inner");
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("withFileLock: lock_timeout when a live holder keeps the lock", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  fs.mkdirSync(`${file}.lock`);
  fs.writeFileSync(join(`${file}.lock`, "pid"), String(process.pid)); // this process is alive
  let err;
  try {
    withFileLock(file, () => "never", { timeoutMs: 60, staleMs: 60000 });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof SecError);
  assert.equal(err.code, "lock_timeout");
  assert.equal(err.status, 503);
  assert.ok(fs.existsSync(`${file}.lock`), "does not remove a live lock");
});

test("withFileLock breaks a stale lock whose pid is dead", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  const dead = spawnSync(process.execPath, ["-e", ""]).pid; // exited child: pid no longer alive
  fs.mkdirSync(`${file}.lock`);
  fs.writeFileSync(join(`${file}.lock`, "pid"), String(dead));
  assert.equal(withFileLock(file, () => "ran", { timeoutMs: 1000 }), "ran");
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("withFileLock breaks a lock older than staleMs", () => {
  const dir = tempDir();
  const file = join(dir, "c.json");
  fs.mkdirSync(`${file}.lock`);
  fs.writeFileSync(join(`${file}.lock`, "pid"), String(process.pid));
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(`${file}.lock`, old, old);
  assert.equal(withFileLock(file, () => "ran", { timeoutMs: 1000, staleMs: 10000 }), "ran");
});

test("withFileLock mutual exclusion across 4 processes x 25 increments = 100", async () => {
  const dir = tempDir();
  const file = join(dir, "counter.json");
  writeFileAtomic(file, JSON.stringify({ n: 0 }));
  const script = `
    const fs = await import("node:fs");
    const { withFileLock, writeFileAtomic } = await import(process.argv[1]);
    const file = process.argv[2];
    for (let i = 0; i < 25; i++) {
      withFileLock(file, () => {
        const n = JSON.parse(fs.readFileSync(file, "utf8")).n;
        writeFileAtomic(file, JSON.stringify({ n: n + 1 }));
      });
    }
  `;
  const runs = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, MODULE_URL, file], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${stderr}`))));
  }));
  await Promise.all(runs);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).n, 100);
  assert.equal(fs.existsSync(`${file}.lock`), false);
});
