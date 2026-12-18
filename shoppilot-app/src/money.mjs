// Money helpers for v2. Modules store whole minor units (paise/cents); legacy fields (amountUsd, totalUsd) hold major units.
export const toMinor = (major) => Math.round(Number(major) * 100);
export const toMajor = (minor) => minor / 100;
const SYMBOL = { USD: "$", INR: "₹", EUR: "€", GBP: "£" };
export function fmtMoney(minor, currency = "USD") {
  const n = minor / 100, s = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return SYMBOL[currency] ? `${SYMBOL[currency]}${s}` : `${currency} ${s}`;
}
