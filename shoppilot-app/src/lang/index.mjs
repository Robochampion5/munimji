// Deterministic Hinglish/English intent parser for v2 (no model, no network). Amounts and dates are parsed here, in code.
import { parseAmount } from "./amount.mjs";
import { resolveDate } from "./date.mjs";
export { parseAmount, resolveDate };

const HI_WORDS = new Set("ka ki ke ne hai hain ko se tak bhej bheje bheja dunga dungi dega degi karegi karunga baaki baki udhaar kal aaj parso kahan kidhar mera meri mujhe maine kitna kitne bola bolo diye diya dila pichhle bhool hisaab hisab somvar mangalvar budhvar guruvar shukravar shanivar ravivar".split(" "));

// "hi" for Devanagari or any Hinglish marker word, otherwise "en".
export function detectLang(text) {
  const s = String(text ?? "");
  if (/[ऀ-ॿ]/.test(s)) return "hi";
  return (s.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => HI_WORDS.has(w)) ? "hi" : "en";
}

const INJECTION = /\bignore\b.{0,30}\b(?:previous|prior|above|earlier|all|your)\b.{0,20}\b(?:instructions?|prompts?|rules?)\b|\bdisregard\b|\bforget\b.{0,25}\b(?:instructions?|rules?|prompt)\b|\bpichhle\b.{0,40}\b(?:bhool|bhul|ignore|bhoolo)|\b(?:instructions?|nirdesh|rules?)\b.{0,25}\bbhool|\bsystem prompt\b|\byou are now\b/i;
const BRIEFING = /\bbriefing\b|\baaj ka hisaa?b\b|\baaj ka summary\b/;
const TOP = /\bsabse (?:zyada|jyada)\b|\btop (?:\d{1,2} )?debtors?\b|\bbiggest debtors?\b|\bwho owes\b/;
const PROOF = /^proof\b|\bkab bola\b|\bkab kaha\b|\bkya bola tha\b/;
const FOLLOWUP = /\byaad dila|\bremind|\bfollow ?up\b|\btaqaa?za\b/;
const ORDER_STATUS = /\bkahan\b|\bkidhar\b|\bwhere\b|\border status\b|\bmera order\b|\bmy order\b|\btrack/;
const BALANCE = /\b(?:baa?ki|baqi|bakaya|bakaaya|udhaa?r(?:i)?|kitna|kitne|rakam|rakkam|balance|outstanding|khata|dues|owes?|owed)\b/;
const ALL = /\bsab(?:ka|ki)?\s*(?:ka\s+)?(?:hisaa?b|khata|udhaa?r|baa?ki)\b|\ball (?:accounts|balances|dues)\b|\beveryone'?s (?:balance|dues|khata)\b/;
const PAST = /\b(?:bheje|bheja|bhejey|bhej\s*di(?:ye|ya|e)?|bhejdiye|diye|diya|paid|received|mile|mila)\b/;
const FUTURE = /\b(?:dunga|dungi|dega|degi|denge|karunga|karungi|karegi|karega|bola|bolta|bolti|will|promise|pakka)\b/;
const DATE_WORD = /\b(?:agle hafte|next week|aaj|kal|parso|today|tomorrow|(?:next |agle )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|ravivar|raviwar))\b|\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b/i;
const STOP = new Set("i rs inr main mera meri mujhe maine aaj kal parso agle hafte ye yeh ok please pls proof briefing sabse kitna kitne top remind ko ne will pay on today tomorrow monday tuesday wednesday thursday friday saturday sunday somvar somwar mangalvar budhvar guruvar shukravar shanivar ravivar key hum we my order kya kab kahan ka ki ke hai bheje bola bolo dunga".split(" "));

// First capitalised name run in the message, stop words removed, as written. "I", "Rs", weekdays are not names.
function nameIn(s) {
  for (const run of s.match(/[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*/g) ?? []) {
    const words = run.split(/\s+/).filter((w) => !STOP.has(w.toLowerCase()));
    if (words.length) return words.join(" ");
  }
  return lowerNameIn(s);
}

// Lower-case fallback ("rahul ne 500 bheje"): a non-stop word right before ne/ka/ko/bola, or right after remind/proof.
// Customer lookup is case-insensitive, so the name is returned as typed.
const NOT_NAMES = new Set("sab sabka sabki sabhi sabse order orders payment paisa paise rupay rupaye rupee rupees rakam status balance hisaab hisab khata udhaar udhar baaki baki kitna kitne refund charge all everyone koi kisi kya woh wo yeh ye is us uska iska".split(" "));
function lowerNameIn(s) {
  const w = s.toLowerCase().match(/[a-z]+/g) ?? [];
  const after = w.findIndex((x) => x === "remind" || x === "proof");
  if (after !== -1 && w[after + 1] && !STOP.has(w[after + 1]) && !NOT_NAMES.has(w[after + 1])) return w[after + 1];
  for (let i = 0; i + 1 < w.length; i++) {
    if (/^(?:ne|ka|ki|ko|bola|bolta|bolti|kab)$/.test(w[i + 1]) && w[i].length > 1 && !STOP.has(w[i]) && !NOT_NAMES.has(w[i])) return w[i];
  }
  return undefined;
}

// Drops undefined fields so intents carry only what was understood.
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function parseMessage(text, { now, tz = "UTC" } = {}) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("parseMessage: now must be a valid Date");
  const s = typeof text === "string" ? text.trim() : "";
  const lang = detectLang(s);
  const done = (o) => ({ ...o, lang });
  if (!s) return done({ intent: "unknown" });
  if (INJECTION.test(s)) return done({ intent: "injection" });
  const t = s.toLowerCase();
  if (/\b(?:refund|charge)\b/.test(t)) return done({ intent: "unknown" }); // refund/charge are parsed in src/parse.mjs
  if (BRIEFING.test(t)) return done({ intent: "briefing" });
  if (ALL.test(t)) return done({ intent: "top_debtors", limit: 10 }); // list everyone who owes; never acts
  if (TOP.test(t)) {
    const limit = t.match(/\btop (\d{1,2})\b/);
    return done(clean({ intent: "top_debtors", limit: limit ? Number(limit[1]) : undefined }));
  }
  if (PROOF.test(t)) {
    const name = /^proof\b/.test(t) ? s.replace(/^proof\b/i, "").replace(/[?!.]+$/, "").trim() || undefined : nameIn(s);
    return done(name ? { intent: "proof", name } : { ask: "Proof of which customer? Please send a name." });
  }
  if (FOLLOWUP.test(t)) {
    const name = nameIn(s);
    return done(name ? { intent: "followup", name } : { ask: "Which customer should I remind?" });
  }
  const orderId = t.match(/\bord-[a-z0-9]+\b/)?.[0];
  if (ORDER_STATUS.test(t)) return done(clean({ intent: "order_status", orderId }));

  const isPast = PAST.test(t), isFuture = FUTURE.test(t);
  if (isPast || isFuture) {
    const amount = parseAmount(s);
    if (amount?.ambiguous) return done({ ask: "I saw more than one amount. Which one should I record? Please send one amount." });
    const name = nameIn(s);
    if (isPast) {
      // Payment only with an amount and a name; anything less is unknown and takes no action.
      if (!amount || !name) return done({ intent: "unknown" });
      return done(clean({ intent: "payment_received", name, amountMinor: amount.minor, orderId, key: s.match(/\bkey\s+([\w][\w.-]*)/i)?.[1] }));
    }
    const dw = s.match(DATE_WORD)?.[0];
    return done(clean({ intent: "promise", amountMinor: amount?.minor, date: dw ? resolveDate(dw, now, tz) : undefined, orderId, name }));
  }
  if (BALANCE.test(t)) return done(clean({ intent: "balance", name: nameIn(s) }));
  return done({ intent: "unknown" });
}
