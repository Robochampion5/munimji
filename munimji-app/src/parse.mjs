// Deterministic, tolerant parser for owner money commands (no model). Returns
//   undefined                       not a money command
//   { ask }                         ambiguous: ask the owner, take no action
//   { name, arguments }             a request_refund / request_charge call
// Amounts are parsed here, in code. A keyless request gets a key derived from (kind, order, amount), so repeating
// the same keyless request produces the same key.
const AMOUNT = /^-?\$?-?\d+(?:\.\d+)?$/;
const ORDER = /^ord-\d+$/i;
const KEY = /^[\w.]*[\d_-][\w.-]*$/; // a key has a digit, "-" or "_": plain words like "please" are not keys

// Strip leading ( " ' and trailing ) " ' , ; : ! ? then one ".", by index so a long run of punctuation stays linear.
function trimToken(t) {
  let a = 0, b = t.length;
  while (a < b && "(\"'".includes(t[a])) a++;
  while (b > a && ")\"',;:!?".includes(t[b - 1])) b--;
  if (b > a && t[b - 1] === ".") b--;
  return t.slice(a, b);
}

export function parseOwnerCommand(text) {
  const kinds = new Set([...text.matchAll(/\b(refund|charge)\b/gi)].map((m) => m[1].toLowerCase()));
  // "wapas kar do" (Hinglish for give back) is a refund.
  if (!kinds.size && /\bwapas\b/i.test(text)) kinds.add("refund");
  if (!kinds.size) return undefined;
  if (kinds.size > 1) return { ask: "Do you want a refund or a charge? Please send one request at a time." };
  const kind = [...kinds][0];
  const tokens = text.split(/\s+/).map(trimToken).filter(Boolean);
  const orders = [...new Set(tokens.filter((t) => ORDER.test(t)).map((t) => t.toLowerCase()))];
  if (orders.length !== 1) return { ask: orders.length ? `Which order? I saw ${orders.join(" and ")}. One request per order, please.` : `Which order should I ${kind}? Please include its id, like ord-12.` };
  const amounts = tokens.filter((t) => AMOUNT.test(t));
  if (amounts.length !== 1) return { ask: amounts.length ? `Which amount should I ${kind} on ${orders[0]}? I saw ${amounts.join(" and ")}.` : `How much should I ${kind} on ${orders[0]}?` };
  const amountUsd = Number(amounts[0].replace("$", ""));
  // Explicit key: the token right after the amount, if it looks like one ("refund ord-1 20 ev-key-1").
  const after = tokens[tokens.indexOf(amounts[0]) + 1];
  const idempotencyKey = after && KEY.test(after) && !ORDER.test(after) ? after : `auto-${kind}-${orders[0]}-${Math.round(amountUsd * 100)}`;
  return { name: `request_${kind}`, arguments: { orderId: orders[0], amountUsd, idempotencyKey } };
}
