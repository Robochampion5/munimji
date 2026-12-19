// Promise proof: quote the stored source message of a customer's latest promise. Rules only, no model, no clock.
import { fmtMoney, toMinor } from "./money.mjs";
import { localParts } from "./tz.mjs";

const last10 = (p) => String(p ?? "").replace(/\D/g, "").slice(-10);
const pad = (n) => String(n).padStart(2, "0");
const localStamp = (iso, tz) => {
  const l = localParts(new Date(iso), tz);
  return `${l.date} ${pad(l.hour)}:${pad(l.minute)}`;
};
const promiseMinor = (p) => p.amountMinor ?? toMinor(p.amountUsd);

// The customer's latest promise (by madeAt). Only promises that belong to this customer (and shop) are considered.
export function findProof({ promises, customer, orderId } = {}) {
  if (!Array.isArray(promises)) throw new Error("findProof: promises must be an array");
  if (!customer?.id) throw new Error("findProof: customer with id is required");
  const mine = promises.filter((p) =>
    p.customerId === customer.id &&
    (!customer.shopId || !p.shopId || p.shopId === customer.shopId) &&
    (!orderId || p.orderId === orderId));
  if (!mine.length) return { none: true };
  // Latest madeAt wins; on a tie the later entry in the array wins.
  let best = mine[0];
  for (const p of mine) if (Date.parse(p.madeAt) >= Date.parse(best.madeAt)) best = p;
  return { promise: best };
}

// Quote the stored text verbatim. Never invent a quote: no source text means no quote.
export function describeProof({ found, customer, tz = "UTC", lang = "en", currency = "USD" } = {}) {
  if (!found || typeof found !== "object") throw new Error("describeProof: found is required");
  if (!customer?.name) throw new Error("describeProof: customer with name is required");
  const name = customer.name;
  if (found.none) {
    return lang === "hi"
      ? `${name} ke records mein koi promise nahi hai.`
      : `There is no promise on record for ${name}.`;
  }
  const p = found.promise;
  if (!p?.id) throw new Error("describeProof: found.promise with id is required");
  const text = p.source?.text;
  if (!text) {
    return lang === "hi"
      ? `Aapke records mein no stored message for ${p.id}: main kuch invent nahi karunga.`
      : `Promise ${p.id} has no stored message, so I can't quote what ${name} said.`;
  }
  const sender = p.source.sender === "owner" ? "owner"
    : last10(p.source.sender) === last10(customer.phone) ? name : "unknown sender";
  const when = localStamp(p.source.at ?? p.madeAt, tz);
  const amount = fmtMoney(promiseMinor(p), currency);
  return lang === "hi"
    ? `${name} ka promise ${p.id} (${when}, ${sender} ne likha): "${text}". Amount ${amount}, due ${p.promisedBy}.`
    : `Promise ${p.id} (${when}, from ${sender}): "${text}". Amount ${amount}, due ${p.promisedBy}.`;
}

// Customer phone lookup. Digits only, last 10 digits. Ambiguous or empty input returns undefined.
export function customerByPhone(customers, phone) {
  if (!Array.isArray(customers)) throw new Error("customerByPhone: customers must be an array");
  const want = last10(phone);
  if (want.length < 10) return undefined;
  const hits = customers.filter((c) => last10(c.phone) === want);
  return hits.length === 1 ? hits[0] : undefined;
}
