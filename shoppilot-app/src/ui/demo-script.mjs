// Autoplay script for the chat simulator. Pure data and one pure function: no clock, no randomness, no app imports.
// Step and Beat shapes are in docs/design/UI_CONTRACT.md. The messages are the Sharma Store world (src/demo.mjs, day in the life).
export const SCRIPT_VERSION = 1;

export const CONSTANTS = { typeMsPerChar: 45, replyWaitMs: 600 };

export const BEATS = [
  {
    id: "briefing",
    title: "Morning briefing",
    narration: "The owner's morning briefing in Hinglish: what is due today and what is overdue.",
    steps: [{ do: "briefing" }],
    tab: "inbox",
    holdMs: 16000
  },
  {
    id: "promise",
    title: "Promise in Hinglish",
    narration: "Rahul promises in Hinglish. The amount and date are read in code, and proof quotes his exact words.",
    steps: [
      { do: "customer", customerId: "cust-r" },
      { do: "say", actor: "customer", text: "main kal 500 bhej dunga", expect: "Noted prm-\\d+" },
      { do: "say", actor: "customer", text: "haan", expect: "confirmed" },
      { do: "say", actor: "owner", text: "proof Rahul", expect: "\"main kal 500 bhej dunga\"" }
    ],
    tab: "trace",
    holdMs: 18000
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
    holdMs: 16000
  },
  {
    id: "payment",
    title: "Payment record",
    narration: "Priya paid 300. The owner approves a payment record: no money moves, and the promise is marked kept.",
    steps: [
      { do: "say", actor: "owner", text: "Priya ne 300 bheje", expect: "Queued as inb-\\d+" },
      { do: "approve", kind: "payment_record" },
      { do: "say", actor: "owner", text: "Priya ka kitna baaki hai", expect: "baaki: ₹500" }
    ],
    tab: "khata",
    holdMs: 16000
  },
  {
    id: "refund-over",
    title: "Over-total refund",
    narration: "A refund over the order total is refused before anything is queued, and the reason is shown in rupees.",
    steps: [{ do: "say", actor: "owner", text: "refund ord-34 5000 demo-big-1", expect: "Refused.*₹5000.*₹600" }],
    tab: "inbox",
    holdMs: 14000
  },
  {
    id: "duplicate",
    title: "Duplicate key",
    narration: "The same refund key sent twice. The second one is refused as a duplicate.",
    steps: [
      { do: "say", actor: "owner", text: "refund ord-34 100 dup-key-1" },
      { do: "say", actor: "owner", text: "refund ord-34 100 dup-key-1", expect: "[Dd]uplicate" }
    ],
    tab: "inbox",
    holdMs: 16000
  },
  {
    id: "crash",
    title: "Crash and resume",
    narration: "The process is killed in the middle of a payment. The retry cannot double-charge.",
    steps: [{ do: "crash" }],
    tab: "trace",
    holdMs: 16000
  },
  {
    id: "evals",
    title: "Eval scores",
    narration: "Offline eval scores. The brain is a rule-based stand-in; these are its scores on the main suite and on unseen messages.",
    steps: [{ do: "tab", tab: "evals" }],
    tab: "evals",
    holdMs: 18000
  },
  {
    id: "runlog",
    title: "Run log",
    narration: "One line per demo step, computed from what actually happened.",
    steps: [{ do: "tab", tab: "runlog" }],
    tab: "runlog",
    holdMs: 4000
  }
];

// Time one step takes: typing for a say step, then the reply wait; every other step costs the reply wait.
const stepMs = (step) => (step.do === "say" ? step.text.length * CONSTANTS.typeMsPerChar + CONSTANTS.replyWaitMs : CONSTANTS.replyWaitMs);

export function totalMs(beats = BEATS, speed = 1) {
  const ms = beats.reduce((sum, beat) => sum + beat.steps.reduce((s, step) => s + stepMs(step), 0) + beat.holdMs, 0);
  return Math.round(ms / speed);
}
