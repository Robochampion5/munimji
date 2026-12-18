import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLine, ensurePrivateDir, withFileLock, writeFileAtomic } from "./security/atomicfile.mjs";

export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const stateDir = (env = process.env) => env.SHOPPILOT_STATE ?? join(APP_ROOT, ".state");

// Files are private (dirs 0700, files 0600), written atomically, and every write runs under a cross-process lock.
export function jsonFile(path, fallback) {
  ensurePrivateDir(dirname(path));
  const read = () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : structuredClone(fallback));
  const write = (value) => withFileLock(path, () => writeFileAtomic(path, JSON.stringify(value, null, 2)));
  return { path, read, write, update: (fn) => withFileLock(path, () => { const v = read(); const out = fn(v); writeFileAtomic(path, JSON.stringify(v, null, 2)); return out; }) };
}

export function jsonl(path) {
  ensurePrivateDir(dirname(path));
  const all = () => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    append: (row) => withFileLock(path, () => appendLine(path, JSON.stringify(row))),
    all,
    // Keep only the rows keep(row) accepts (used by erasure).
    rewrite: (keep) => withFileLock(path, () => { const rows = all().filter(keep); writeFileAtomic(path, rows.map((r) => `${JSON.stringify(r)}\n`).join("")); return rows.length; })
  };
}
