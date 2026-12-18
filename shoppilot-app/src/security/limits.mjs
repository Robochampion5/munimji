import { SecError } from "./errors.mjs";

export const LIMITS = Object.freeze({
  messageChars: 2000,
  bodyBytes: 16384,
  jsonDepth: 6,
  jsonKeys: 64,
  idChars: 40,
  ratePerMinute: 30,
});

// ord-34, inb-7, cust-r, shop-in, tr-12, ui-crash-3. `$` (no m flag) rejects a trailing newline.
export const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+){1,3}$/;

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const BIDI_RE = /[‪-‮⁦-⁩]/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function validateId(value, what = "id") {
  if (typeof value !== "string" || value.length > LIMITS.idChars || !ID_RE.test(value)) {
    throw new SecError(400, "bad_id", `invalid ${what}`);
  }
  return value;
}

export function validateText(value) {
  if (typeof value !== "string") throw new SecError(400, "not_text", "text must be a string");
  if (value.trim().length === 0) throw new SecError(400, "empty", "text is empty");
  if ([...value].length > LIMITS.messageChars) {
    throw new SecError(400, "too_long", `text is over ${LIMITS.messageChars} characters`);
  }
  if (CONTROL_RE.test(value)) throw new SecError(400, "control_chars", "text has control characters");
  if (!value.isWellFormed()) throw new SecError(400, "bad_unicode", "text has a lone surrogate");
  if (BIDI_RE.test(value)) throw new SecError(400, "bidi_override", "text has a bidi override");
  return value;
}

// Recursion depth is capped by maxDepth, so a deep body fails before it recurses far.
function walk(value, depth, opts, state) {
  if (value === null || typeof value !== "object") return;
  if (depth > opts.maxDepth) throw new SecError(400, "too_deep", "JSON is nested too deeply");
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, opts, state);
    return;
  }
  const keys = Object.keys(value);
  state.keys += keys.length;
  if (state.keys > opts.maxKeys) throw new SecError(400, "too_many_keys", "JSON has too many keys");
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) throw new SecError(400, "forbidden_key", `forbidden key ${key}`);
    walk(value[key], depth + 1, opts, state);
  }
}

export function parseJsonBody(raw, opts = {}) {
  const o = {
    maxBytes: opts.maxBytes ?? LIMITS.bodyBytes,
    maxDepth: opts.maxDepth ?? LIMITS.jsonDepth,
    maxKeys: opts.maxKeys ?? LIMITS.jsonKeys,
  };
  const bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.length;
  if (bytes > o.maxBytes) throw new SecError(413, "body_too_large", "body is too large");
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  if (text.trim().length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SecError(400, "bad_json", "body is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SecError(400, "not_object", "body must be a JSON object");
  }
  walk(parsed, 1, o, { keys: 0 });
  return parsed;
}
