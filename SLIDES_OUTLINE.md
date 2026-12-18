# ShopPilot slides outline (6 slides)

**1. The problem**
- Small shops chase late payments by hand, over WhatsApp.
- A wrong refund or a double charge costs real money.
- Speaker note: "The owner is busy running the shop. The money is what gets lost."

**2. What ShopPilot does**
- Tracks customer payment promises and confirms them.
- Drafts follow-ups overnight; nothing is sent until the owner approves.
- Guards refunds and charges, and asks the owner about anything risky.
- Speaker note: "It is an assistant that proposes. The owner decides."

**3. How it stays safe**
- Owner approval before any money moves.
- Never charges twice: each payment has a key, and a replay is blocked.
- Refund limits are checked in whole cents, against the order total.
- Opt-out is respected, including reworded opt-outs.
- Speaker note: "Each of these rules is tested, not just stated."

**4. Architecture**
- Inbox: every proposed action waits there with its reason.
- Firewall: default-deny; every tool needs a rule, and direct refund, charge and send tools are never callable.
- Payment saga: charge or refund steps that resume after a crash.
- Rule-based brain: a deterministic stand-in for a model, with no keys.
- Sandbox: the only bank is a local ledger.
- Speaker note: "The brain is the part that a real model would replace later."

**5. Results**
- Offline evals: 85 of 85 pass. The original 41 went from 20 to 41; the 44 new v2 cases from 3 to 44.
- Held-out set of 17 unseen messages: 8 pass before the fixes, 16 after.
- 454 tests pass (one todo: a known money-rule finding awaiting a decision), including a 10,000-message fuzz and seeded invariant tests.
- `pnpm security` prints one table: security tests, secret scan, audit, dangerous-API grep, PII in logs, pinned dependencies.
- Demo RUN LOG: 14 of 14 steps pass, including a Hinglish day in the life; no real money moves.
- Speaker note: "These are offline checks on our own cases. They are not a benchmark."

**5b. Live demo: the simulator**
- A local chat simulator (`pnpm ui`): owner chat, customer chat and a control room with Inbox, Khata, Trace, Evals and Run log. Not connected to any messaging service.
- "Play demo" runs the nine beats from `DEMO.md`; every bot reply has a "Why?" trace.
- Speaker note: "Same code as the command line. The page adds no rules of its own."

**6. Honest limits and next steps**
- Held-out ho-14 fails (wrong number in the case itself).
- v2 adds Hinglish and rupee parsing, khata, reconciliation, proof, briefing and self-service, all rule-based.
- Natural language needs a real model; the current brain only handles fixed phrasings.
- Future AGI and WhatsApp are not connected yet.
- Speaker note: "Next: connect WhatsApp and a model, with the owner still in the loop."
