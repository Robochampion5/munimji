import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const stateDir = (env = process.env) => env.SHOPPILOT_STATE ?? join(APP_ROOT, ".state");

// shortcut: read-modify-write with no lock, so one process at a time; move to SQLite when two writers matter.
export function jsonFile(path, fallback) {
  mkdirSync(dirname(path), { recursive: true });
  const read = () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : structuredClone(fallback));
  const write = (value) => {
    writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2));
    renameSync(`${path}.tmp`, path);
  };
  return { path, read, write, update: (fn) => { const v = read(); const out = fn(v); write(v); return out; } };
}

export function jsonl(path) {
  mkdirSync(dirname(path), { recursive: true });
  return {
    append: (row) => appendFileSync(path, `${JSON.stringify(row)}\n`),
    all: () => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])
  };
}
