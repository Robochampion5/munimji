// A phone-like run: 8+ digits, optional leading +, single space/dash/dot between digits. No nested quantifiers, so linear time.
const RUN_RE = /\+?\d(?:[ .-]?\d)*/g;
// shortcut: an 8-digit date written as 2026-12-20 or 20-12-2026 is exempt, so a phone written that way is not masked.
const DATE_RE = /^(\d{4}[-.]\d{2}[-.]\d{2}|\d{2}[-.]\d{2}[-.]\d{4})$/;
const MAX_DEPTH = 20;

export function maskPhone(value) {
  const digits = String(value).replace(/\D/g, "");
  return `••••${digits.slice(-4)}`;
}

export function maskPhones(text) {
  return text.replace(RUN_RE, (run) => {
    const digits = run.replace(/\D/g, "");
    if (digits.length < 8 || DATE_RE.test(run)) return run;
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
