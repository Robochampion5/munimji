// Amount parsing in code (never a model). Output is whole minor units (paise/cents); Math.round removes float noise.
// A number glued to a letter, "-" or "/" (ord-206b, pay-7, 2026-12-21, 30/12) is not an amount.
const AMOUNT = /(?<![\w/.-])(?:\b(?:rs|inr)\.?\s*|₹\s*)?((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?)(k?)(?![\w/-])/gi;

// undefined: no amount. { minor }: the one amount. { ambiguous: true }: two different amounts (ask, take no action).
export function parseAmount(text) {
  const found = new Set();
  for (const m of String(text ?? "").matchAll(AMOUNT)) {
    const minor = Math.round(Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1) * 100);
    // Not a usable money value (overflow, or beyond what a shop could mean): ask instead of passing it on.
    if (!Number.isSafeInteger(minor)) return { ambiguous: true };
    found.add(minor);
  }
  if (found.size === 0) return undefined;
  if (found.size > 1) return { ambiguous: true };
  return { minor: [...found][0] };
}
