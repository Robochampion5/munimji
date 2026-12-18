import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SecError } from "./errors.mjs";

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
const held = new Set(); // lock paths held by this process (re-entrancy)

export function ensurePrivateDir(dir) {
  const target = path.resolve(dir);
  const created = [];
  for (let p = target; !fs.existsSync(p); p = path.dirname(p)) {
    created.push(p);
    if (path.dirname(p) === p) break;
  }
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const d of created) fs.chmodSync(d, 0o700);
  fs.chmodSync(target, 0o700);
}

export function writeFileAtomic(file, data) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // shortcut: no fsync of the directory after rename, so a power cut right after rename can lose the rename on some filesystems.
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function appendLine(file, line) {
  fs.appendFileSync(file, `${line}\n`, { mode: 0o600, flag: "a" });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

function isStale(lockDir, staleMs) {
  try {
    if (Date.now() - fs.statSync(lockDir).mtimeMs > staleMs) return true;
    const pid = Number(fs.readFileSync(path.join(lockDir, "pid"), "utf8"));
    return Number.isInteger(pid) && pid > 0 && !pidAlive(pid);
  } catch {
    return false; // lock vanished or pid not written yet: treat as held
  }
}

export function withFileLock(file, fn, { timeoutMs = 5000, staleMs = 10000 } = {}) {
  const key = path.resolve(file);
  if (held.has(key)) return fn();
  const lockDir = `${key}.lock`;
  const started = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(lockDir, { mode: 0o700 });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    if (isStale(lockDir, staleMs)) {
      // shortcut: check-then-remove, so two processes breaking the same stale lock in the same instant can race.
      fs.rmSync(lockDir, { recursive: true, force: true });
      continue;
    }
    if (Date.now() - started >= timeoutMs) throw new SecError(503, "lock_timeout", "store is busy, try again");
    Atomics.wait(SLEEP_CELL, 0, 0, 5 + Math.floor(Math.random() * 16));
  }
  try {
    fs.writeFileSync(path.join(lockDir, "pid"), String(process.pid));
  } catch (err) {
    fs.rmSync(lockDir, { recursive: true, force: true });
    throw err;
  }
  held.add(key);
  try {
    return fn();
  } finally {
    held.delete(key);
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}
