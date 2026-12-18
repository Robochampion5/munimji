// Relative dates in code, resolved against the shop's "now" and timezone. A weekday never resolves to today.
import { localParts, addDays } from "../tz.mjs";

const WEEKDAYS = { sunday: 0, ravivar: 0, raviwar: 0, monday: 1, somvar: 1, somwar: 1, tuesday: 2, mangalvar: 2, mangalwar: 2, wednesday: 3, budhvar: 3, budhwar: 3, thursday: 4, guruvar: 4, guruwar: 4, friday: 5, shukravar: 5, shukrawar: 5, saturday: 6, shanivar: 6, shaniwar: 6 };

// "YYYY-MM-DD" in the shop timezone, or undefined for an unknown or impossible date.
export function resolveDate(word, now, tz = "UTC") {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("resolveDate: now must be a valid Date");
  if (typeof word !== "string") return undefined;
  const w = word.trim().toLowerCase().replace(/\s+/g, " ");
  const today = localParts(now, tz);
  if (w === "aaj" || w === "today") return today.date;
  if (w === "kal" || w === "tomorrow") return addDays(today.date, 1);
  if (w === "parso") return addDays(today.date, 2);
  if (w === "agle hafte" || w === "next week") return addDays(today.date, 7);
  const wd = w.match(/^(?:next |agle )?([a-z]+)$/);
  if (wd && Object.hasOwn(WEEKDAYS, wd[1])) return addDays(today.date, ((WEEKDAYS[wd[1]] - today.weekday + 7) % 7) || 7);
  const iso = w.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), dmy = w.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const [y, mo, d] = iso ? [+iso[1], +iso[2], +iso[3]] : dmy ? [+dmy[3], +dmy[2], +dmy[1]] : [];
  if (y === undefined) return undefined;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return undefined;
  return check.toISOString().slice(0, 10);
}
