// One pass, two alternatives. A date or date-time (2026-12-20, 2026-12-20 09:30, 2026-12-20T09:30:00Z, 20-12-2026) matches first
// and is left alone; otherwise a phone-like run (optional +, single space/dash/dot between digits) is masked when it has 8+ digits.
// No nested quantifiers, so linear time.
const TOKEN_RE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{2}[-.]\d{2}[-.]\d{4}|\+?\d(?:[ .-]?\d)*/g;
const MAX_DEPTH = 20;

export function maskPhone(value) {
  const digits = String(value).replace(/\D/g, "");
  return `••••${digits.slice(-4)}`;
}

export function maskPhones(text) {
  return text.replace(TOKEN_RE, (tok) => {
    const digits = tok.replace(/\D/g, "");
    if (digits.length < 8 || /^\d{4}-\d{2}-\d{2}|^\d{2}[-.]\d{2}[-.]\d{4}$/.test(tok)) return tok;
    return maskPhone(digits);
  });
}

export function redactDeep(value, fn = maskPhones, depth = 0) {
  if (depth > MAX_DEPTH) return "[deep]";
  if (typeof value === "string") return fn(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, fn, depth + 1));
  const out = {};
  for (const key of Object.keys(value)) {
    // defineProperty so a key named __proto__ stays a plain key
    Object.defineProperty(out, key, {
      value: redactDeep(value[key], fn, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
