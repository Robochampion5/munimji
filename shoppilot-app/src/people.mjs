// Resolve a spoken customer reference within one shop. Ambiguity is returned, never guessed.
const norm = (s) => String(s).trim().toLowerCase();
export function resolveCustomer(customers, shopId, ref) {
  const mine = customers.filter((c) => !shopId || c.shopId === shopId), r = norm(ref);
  const exact = mine.filter((c) => [c.id, c.phone, c.name].some((v) => norm(v) === r));
  if (exact.length) return exact.length === 1 ? { customer: exact[0] } : { ambiguous: exact };
  const part = mine.filter((c) => norm(c.name).split(/\s+/).includes(r));
  if (part.length === 1) return { customer: part[0] };
  return part.length ? { ambiguous: part } : { none: true };
}
