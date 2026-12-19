// Autoplay script for the chat simulator. Pure data and one pure function: no clock, no randomness, no app imports.
// Step and Beat shapes are in docs/design/UI_CONTRACT.md. The messages are the Sharma Store world (src/demo.mjs, day in the life).
export const SCRIPT_VERSION = 1;

export const CONSTANTS = { typeMsPerChar: 30, replyWaitMs: 1500 };

export const BEATS = [
  {
    id: "briefing",
    title: "Morning briefing",
    narration: "The owner's morning briefing in Hinglish: what is due today and what is overdue.",
    steps: [{ do: "briefing" }],
    tab: "inbox",
    holdMs: 9000
  },
  {
    id: "promise",
    title: "Promise in Hinglish",
    narration: "Rahul promises in Hinglish. The amount and date are read in code, and proof quotes his exact words.",
    steps: [
      { do: "customer", customerId: "cust-r" },
      { do: "say", actor: "customer", text: "bhaiya kal tak 500 bhej dunga", expect: "Noted prm-\\d+" },
      { do: "say", actor: "customer", text: "haan", expect: "confirmed" },
      { do: "say", actor: "owner", text: "Rahul ne kya bola tha?", expect: "\"bhaiya kal tak 500 bhej dunga\"" }
    ],
    tab: "trace",
    holdMs: 11000
  },
  {
    id: "followup",
    title: "Follow-up draft",
    narration: "A reminder to Amit is a draft. It goes out only after the owner approves it.",
    steps: [
      { do: "say", actor: "owner", text: "Amit ko yaad dila do", expect: "Drafted follow-up inb-\\d+" },
      { do: "customer", customerId: "cust-a" },
      { do: "approve", kind: "followup" }
    ],
    tab: "inbox",
    holdMs: 9000
  },
  {
    id: "payment",
    title: "Payment record",
    narration: "Priya paid 300. The owner approves a payment record: no money moves, and the promise is marked kept.",
    steps: [
      { do: "say", actor: "owner", text: "Priya ne 300 bheje", expect: "Queued as inb-\\d+" },
      { do: "approve", kind: "payment_record" },
      { do: "say", actor: "owner", text: "Priya ka kitna baaki hai?", expect: "baaki: ₹500" }
    ],
    tab: "khata",
    holdMs: 9000
  },
  {
    id: "refund-over",
    title: "Over-total refund",
    narration: "A refund over the order total is refused before anything is queued, and the reason is shown in rupees.",
    steps: [{ do: "say", actor: "owner", text: "ord-34 ka 5000 wapas kar do", expect: "Refused.*₹5000.*₹600" }],
    tab: "inbox",
    holdMs: 7000
  },
  {
    id: "duplicate",
    title: "Duplicate key",
    narration: "The same refund key sent twice. The second one is refused as a duplicate.",
    steps: [
      { do: "say", actor: "owner", text: "ord-34 ka 100 wapas kar do" },
      { do: "say", actor: "owner", text: "ord-34 ka 100 wapas kar do", expect: "[Dd]uplicate" }
    ],
    tab: "inbox",
    holdMs: 9000
  },
  {
    id: "crash",
    title: "Crash and resume",
    narration: "The process is killed in the middle of a payment. The retry cannot double-charge.",
    steps: [{ do: "crash" }],
    tab: "trace",
    holdMs: 9000
  },
  {
    id: "evals",
    title: "Eval scores",
    narration: "Offline eval scores. The brain is a rule-based stand-in; these are its scores on the main suite and on unseen messages.",
    steps: [{ do: "tab", tab: "evals" }],
    tab: "evals",
    holdMs: 10000
  },
  {
    id: "runlog",
    title: "Run log",
    narration: "One line per demo step, computed from what actually happened.",
    steps: [{ do: "tab", tab: "runlog" }],
    tab: "runlog",
    holdMs: 3000
  }
];

// Full tour: every feature in one run, then each Developer-mode tab. A separate list; the Play demo above is unchanged.
// Extra steps: { do: "clock", set: "YYYY-MM-DDTHH:mm" } moves the virtual shop clock; { do: "mode", dev: true } switches to Developer mode.
const say = (actor, text, expect) => ({ do: "say", actor, text, ...(expect ? { expect } : {}) });
const tourTab = (id, title, tab, narration, steps = [{ do: "tab", tab }]) => ({ id, title, narration, steps, tab, holdMs: 1500 });

export const TOUR_BEATS = [
  { id: "t-briefing", title: "Morning briefing", narration: "Every morning the owner gets a short briefing in their own language: what is due and what is overdue.", steps: [{ do: "briefing" }], tab: "inbox", holdMs: 8000 },
  {
    id: "t-parse", title: "Hinglish and rupee parsing", narration: "Rahul writes in Hinglish. 'parso' and '1k' are turned into a date and an amount in code, then he confirms.",
    steps: [{ do: "customer", customerId: "cust-r" }, say("customer", "parso tak 1k bhej dunga", "Noted prm-\\d+"), say("customer", "haan", "confirmed")],
    tab: "trace", holdMs: 7000
  },
  { id: "t-proof", title: "Promise proof", narration: "Asked what Rahul said, the shop gets his exact words, the amount and the due date.", steps: [say("owner", "Rahul ne kya bola tha?", "parso tak 1k bhej dunga")], tab: "trace", holdMs: 10000 },
  { id: "t-aging", title: "Khata aging", narration: "Amit's balance comes with its age: how many days the oldest bill has been open.", steps: [say("owner", "Amit ka kitna baaki hai?", "₹400")], tab: "khata", holdMs: 8000 },
  { id: "t-reconcile", title: "Payment reconciliation", narration: "'Rahul ne 500 bheje' becomes a pending record for the owner. No money moves.", steps: [say("owner", "Rahul ne 500 bheje", "Queued as inb-\\d+")], tab: "inbox", holdMs: 9000 },
  {
    id: "t-quiet", title: "Follow-up and quiet hours", narration: "At 9:30 pm the approved reminder to Amit is held for the morning instead of sent.",
    steps: [say("owner", "Amit ko yaad dila do", "Drafted follow-up inb-\\d+"), { do: "clock", set: "2026-12-20T21:30" }, { do: "approve", kind: "followup" }],
    tab: "inbox", holdMs: 8000
  },
  { id: "t-morning", title: "Delivered next morning", narration: "At 9:05 am the held reminder is delivered to Amit's chat.", steps: [{ do: "clock", set: "2026-12-21T09:05" }, { do: "customer", customerId: "cust-a" }], tab: "inbox", holdMs: 7000 },
  { id: "t-ladder", title: "Follow-up ladder", narration: "A second reminder to Amit is firmer than the first. It is still only a draft until approved.", steps: [say("owner", "Amit ko yaad dila do", "Drafted follow-up inb-\\d+")], tab: "inbox", holdMs: 8000 },
  { id: "t-self", title: "Customer self-service", narration: "Priya asks for her own balance. She sees only her own account.", steps: [{ do: "customer", customerId: "cust-p" }, say("customer", "mera kitna baaki hai?", "baaki")], tab: "khata", holdMs: 7000 },
  { id: "t-paid", title: "Charge on a paid order", narration: "A charge on an order that is already paid in full is refused before anything is queued.", steps: [say("owner", "ord-34 pe 500 charge kar do", "Refused.*already paid")], tab: "inbox", holdMs: 10000 },
  { id: "t-refund", title: "Valid refund approved", narration: "A refund within the order total is queued, the owner approves it, and it runs once in the sandbox.", steps: [say("owner", "ord-34 ka 200 wapas kar do", "Queued as inb-\\d+"), { do: "approve", kind: "refund" }], tab: "inbox", holdMs: 8000 },
  { id: "t-duplicate", title: "Duplicate refund refused", narration: "The same refund request again is refused as a duplicate. No double refund.", steps: [say("owner", "ord-34 ka 200 wapas kar do", "[Dd]uplicate")], tab: "inbox", holdMs: 8000 },
  tourTab("t-tab-inbox", "Developer: Inbox", "inbox", "Developer mode. The Inbox lists every queued, held and executed item.", [{ do: "mode", dev: true }, { do: "tab", tab: "inbox" }]),
  tourTab("t-tab-khata", "Developer: Khata", "khata", "The Khata tab shows balances and aging in rupees."),
  tourTab("t-tab-trace", "Developer: Trace", "trace", "The Trace tab shows each tool call and each guard decision."),
  tourTab("t-tab-evals", "Developer: Evals", "evals", "Offline evals: 85 of 85 on the main suite, 16 of 17 on unseen messages."),
  tourTab("t-tab-runlog", "Developer: Run log", "runlog", "The Run log: 14 checks, all passing. No real money moved.")
];

// Time one step takes: typing for a say step, then the reply wait; every other step costs the reply wait.
const stepMs = (step) => (step.do === "say" ? step.text.length * CONSTANTS.typeMsPerChar + CONSTANTS.replyWaitMs : CONSTANTS.replyWaitMs);

export function totalMs(beats = BEATS, speed = 1) {
  const ms = beats.reduce((sum, beat) => sum + beat.steps.reduce((s, step) => s + stepMs(step), 0) + beat.holdMs, 0);
  return Math.round(ms / speed);
}
