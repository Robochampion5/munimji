// One pass, two alternatives. KEEP matches first and is left alone: a real date or date-time (2026-12-20, 2026-12-20 09:30,
// 2026-12-20T09:30:00Z, 20-12-2026), or a currency amount right before a date (₹400 2026-12-15), which would otherwise read as one long number.
// Anything else phone-like (optional +, single space/dash/dot between digits) is masked when it has 8+ digits.
// Impossible months or days, and dates that run on into more digits (2026-12-1598), are not dates. No nested quantifiers, so linear time.
const DATE = String.raw`(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![-.]?\d)`;
const KEEP = [
  String.raw`(?:[₹$€£]|\b(?:Rs\.?|INR|USD)) ?\d{1,7}(?:\.\d{1,2})?(?= ${DATE})`,
  String.raw`${DATE}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3}(?!\d))?)?(?:Z|[+-]\d{2}:?\d{2}(?!\d))?)?`,
  String.raw`(?:0[1-9]|[12]\d|3[01])[-.](?:0[1-9]|1[0-2])[-.](?:19|20)\d{2}(?![-.]?\d)`
].join("|");
const TOKEN_RE = new RegExp(String.raw`(${KEEP})|\+?\d(?:[ .-]?\d)*`, "g");
const MAX_DEPTH = 20;

export function maskPhone(value) {
  const digits = String(value).replace(/\D/g, "");
  return `••••${digits.slice(-4)}`;
}

export function maskPhones(text) {
  return text.replace(TOKEN_RE, (tok, keep) => (keep || tok.replace(/\D/g, "").length < 8 ? tok : maskPhone(tok)));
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
