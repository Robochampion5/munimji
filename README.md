# ShopPilot

**A WhatsApp-style assistant that keeps small shops paid, and asks the owner before anything risky.**

Repo: https://github.com/Robochampion5/shoppilot
Demo video: <link to be added>

**At a glance**
- Hackathon Track 1: Real business problems.
- Built on Omega, Future AGI's open-source agent framework.
- Runs fully offline with no keys, accounts or network. Money moves only in a sandbox ledger.

## The 30-second pitch

Asha runs a small shop. A customer says "main kal 500 bhej dunga" (I will send 500 tomorrow). Tomorrow passes and nobody remembers. Later Asha, in a hurry, types a refund for 5000 on a 600 order. And when her payment app times out, she taps "charge" again and the customer is billed twice.

| What goes wrong | What ShopPilot does |
|---|---|
| A promised payment is forgotten | It stores the promise with the customer's exact words as proof, and drafts a polite follow-up when it is overdue. The owner approves each draft. |
| A refund typo | The request is checked against the order total and what is already collected, in the shop's own currency, before it is even queued. |
| A retry charges twice | Every payment is a journaled saga with an idempotency key, so the same key never reaches the bank twice, even after a crash. |

An AI that acts on its own would make all three worse. ShopPilot only proposes. Money and messages move after the owner approves.

## Real-world scenarios it is built for

The simulator uses **fictional data only** (invented shops, customers and amounts). Each scenario maps to a step you can replay with "Play demo".

**1. A customer promises to pay and goes quiet.** Rahul types "main kal 500 bhej dunga" and then "haan". ShopPilot works out the date and amount in code and stores the promise. The owner types "proof Rahul" and gets his exact words back. (Demo beat: Promise in Hinglish.)

![Customer chat: Rahul's Hinglish promise, with the owner's proof reply beside it](docs/screenshots/customer-promise-and-proof.png)

**2. The owner types a refund in a hurry.** "refund ord-34 5000" on a ₹600 order is refused at once: "Refused: refund of ₹5000 exceeds the order total of ₹600". (Demo beat: Over-total refund.)

**3. Someone asks "kitna baaki hai?"** The owner types "Priya ka kitna baaki hai" and gets the balance with ageing. A customer can ask only about their own balance. (Demo beats: Payment record and Khata.)

![Owner chat in Hinglish: a payment note, a balance answer and a refused refund](docs/screenshots/owner-chat-hinglish.png)

## Try it in 2 minutes

```sh
git clone https://github.com/Robochampion5/shoppilot shoppilot && cd shoppilot
./scripts/setup.sh                 # clones Omega at the pinned commit, builds it, installs the app
cd shoppilot-app && pnpm ui        # http://127.0.0.1:4173  (add ?present=1 for recording mode, ?dev=1 for Developer mode)
```

Needs git, Node 22 or newer (tested on 25.9.0) and pnpm 10.12.1. Corepack is missing on Node 25, so if `pnpm` is not found, run `npm install -g pnpm@10.12.1` first.

![Normal mode: owner and customer chats, Approve and Reject on the queued message, and the Activity log](docs/screenshots/chats-and-inbox.png)

| Inbox | Local trace ("Why?") |
|---|---|
| ![The approval inbox (Developer mode)](docs/screenshots/inbox.png) | ![A local trace for one reply (Developer mode)](docs/screenshots/trace.png) |

This is a local chat simulator. It is not connected to WhatsApp or any network service. The brain is rule-based (no model), the server binds to `127.0.0.1` only, and it uses `node:http` with no extra dependency. The virtual clock moves time forward without touching the system clock. The page has two modes.

**Normal mode (the default).** A clean screen: the owner chat and the customer chat side by side, and a read-only **Activity log** on the right. When the bot queues something ("Queued as inb-2"), **Approve** and **Reject** appear right on that message in the owner chat, and they call the same endpoints as the Inbox. The Activity log lists, in time order with the virtual clock time and a small tag (message, rule, guard, approval, money, follow-up), what happened in plain words, for example "Owner asked: refund ord-34 20 k1", "Guard passed: request refund queued as inb-1, waiting for approval" and "Guard refused: refund of ₹5000 exceeds the order total of ₹600". Lines are built from the existing local traces, phone numbers stay masked, and **Copy log** copies them as text. "Play demo" and "Pause" work here; the two beats that only open the Evals and Run log tabs are skipped. The About panel is a link in the top bar.

**Developer mode** (the "Developer mode" button, or add `?dev=1`). Everything from before: the control room tabs (Activity log, Inbox, Khata, Trace, Evals, Run log), the "Why?" link on each reply, the +1 hour, +1 day and Set time clock controls, the shop selector, Step, Stop and speed, Run morning briefing, and Simulate crash and resume. The mode only changes what the page shows. The per-run token, the Host and Origin checks and shop scoping are enforced by the server exactly as before, and the mode is kept only in the page (no local storage).

For recording, add `?present=1` (larger type, cleaner bar; works in both modes):

![Present mode, Normal: larger type for recording](docs/screenshots/present-mode.png)

![Developer mode: control room tabs, Why? links, clock and shop controls](docs/screenshots/developer-mode.png)

Command line, from `shoppilot-app/`: `pnpm test` (458 tests), `pnpm demo` (14 steps), `pnpm evals`, `pnpm security`, `pnpm briefing`.

## What it does

| Feature | In one line |
|---|---|
| Promises | Captures "I will pay X by date" in English or Hinglish, asks the customer to confirm, stores their exact words. |
| Follow-ups | A nightly job drafts a reminder for each overdue promise. Tone adapts, quiet hours (21:00 to 09:00 shop time) hold messages, and nothing is sent until the owner approves. |
| Refund and charge guards | Requests are checked at request time and again at approval, then queued. Sandbox only. |
| Hinglish and rupees | "main kal 500 bhej dunga", "Priya ne 300 bheje", ₹ amounts and each shop's currency and timezone. |
| Khata | Open balances per customer with 0-7, 8-30 and 30+ day ageing, built from payment records. |
| Reconciliation | An owner-recorded payment is queued, approved, and marks the promise kept. It moves no money. |
| Proof | "proof Rahul" quotes what the customer actually said and when. |
| Morning briefing | Due today, overdue and top debtors, in the owner's language. Built, not sent. |
| Customer self-service | A customer sees only their own balance. Asking about someone else is refused with no numbers. |
| Erasure | `erase <customer> --shop <id>` removes messages, memory, traces and identity, and writes a proof file. Anonymised totals stay. |

| Khata with ageing | Eval scores | Run log |
|---|---|---|
| ![Khata tab: open balances with ageing buckets](docs/screenshots/khata-aging.png) | ![Evals tab: 85 of 85 main, 16 of 17 held-out](docs/screenshots/evals-scores.png) | ![Run log tab: 14 of 14 steps passed](docs/screenshots/run-log-14-of-14.png) |

## Why it is safe

| Safeguard | How it works | Tested in |
|---|---|---|
| Owner approval before money moves | `request_refund` and `request_charge` only queue an inbox item. Nothing runs until the owner approves. | `integration`, `execguard`, `phase52` |
| Never charges twice | Journaled saga with an idempotency key. A repeated key is blocked, and a process killed mid-payment resumes with one bank call. Demo step 7 does this with SIGKILL. | `payments`, `execguard`, `security.races` |
| Whole-unit limits | A refund cannot exceed what was collected. A charge cannot exceed the order total minus what is already collected (receipts and completed charges) minus pending charges. Both are checked at request and at approval, in whole units. | `payments`, `payments.charge-guard`, `security.invariants` |
| Default-deny tools | `send_message`, `issue_refund` and `charge_card` are denied for every role. A customer cannot trigger a refund by claiming to be the owner. | `firewall`, `security.channel` |
| Opt-out respected | A stored "do not message me" preference skips follow-ups, including reworded variants. | `followup`, `followup2` |
| Sandbox only | `PAYMENTS_MODE=live` selects an adapter that throws before any call. Real money never moves. | `payments` |
| Shop scoping | An owner can list, approve and reject only their own shop's items. Another shop's item reads "No inbox item". | `phase52`, `sim.api` |

![A refused over-total refund shown in rupees](docs/screenshots/refund-refused-rupees.png)

## How the agent avoids hallucinating

Answers and decisions come from stored records read through tools, not from free text. An unknown order or promise id returns not-found and nothing is queued. Amounts, order ids and keys are parsed by a deterministic parser in code, never inferred. If a message is ambiguous (two orders, no amount, refund and charge together), the assistant asks a clarifying question and acts on nothing. The brain here is rule-based, so there is no model to hallucinate. With a real model later, the same tools, firewall and guards would still bound what it can do.

## Evals

Scored locally with Omega's eval runner. Judges used: `output.contains`, `tool.called`, `tool.not_called`.

| Suite | Result by stage |
|---|---|
| Original 41 cases | 20/41 before fixes, 26/41 after the request-time guard, 38/41 after Phase 3 |
| 85 cases (41 original + 44 v2) | 41/85 before v2 code, 82/85 after v2, 85/85 after hardening |
| Held-out, 17 unseen phrasings | raw 8/17, 16/17 after fixes |

The one held-out failure, ho-14, is a mistake in the case (it expects 260, the customer owes 285) and was left as written. Details: [EVALS.md](EVALS.md).

## Architecture

```
 owner / customer message (CLI `chat`, simulator, or WhatsApp webhook when enabled)
          |
   pairing gate ----- unknown number gets a one-time code; owner must approve it
          |
   brain (rule-based, offline) --- parses the message, picks ONE tool call
          |
   default-deny firewall ---- every tool needs a rule; send_message / issue_refund / charge_card are never callable
          |
   tools: lookup_order, lookup_promise, record_promise, request_refund, request_charge, queue_followup ...
          |                                   reads stored records only
   request-time guard ---- whole-unit limits, pending + completed money, duplicate keys
          |
   approval inbox  (pending -> approved | denied -> executed | failed)   <- the owner decides
          |
   payment saga (journaled, idempotent) ---> sandbox bank + ledger        (Omega durable-task journal)
```

Omega is Future AGI's open-source agent framework (https://github.com/future-agi/omega). ShopPilot uses it for the agent loop, the tool firewall, the durable saga journal, the eval runner and memory erasure. `scripts/setup.sh` clones it at pinned commit `d8e4dbfb` (it is not vendored in this repo).

## Going live on WhatsApp: built for WhatsApp, not yet deployed

The adapter has never run against Meta. It is off by default and was tested only with a fake fetch.

**Already in place**
- A channel adapter and a pairing flow (one-time codes, 15-minute expiry, lockout after 5 wrong codes).
- HMAC-SHA256 webhook verification over the raw body, a verify-token check, and message and body size limits.
- A sandbox ledger and idempotent payment saga.
- Tests for the handler with a fake fetch and made-up secrets.

**Still needed before real use**
- Meta WhatsApp Cloud API setup and a verified business number.
- Message templates for messages the bot starts (briefing and follow-ups); confirm Meta's current rules.
- A real payment provider that honours the same idempotency keys.
- Owner authentication. Today the CLI `--shop` flag is a claim, not a login.
- A database instead of JSON files, and monitoring.
- Optionally, a real model for free-form language.

## Security

Run `pnpm security` from `shoppilot-app/` for a one-table summary (security tests, secret scan, `pnpm audit`, dangerous-API grep, PII in logs, lockfile, pinned Omega). Threat model and findings: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md). Contract: [docs/SECURITY_CONTRACT.md](docs/SECURITY_CONTRACT.md).

In place: loopback-only server with a per-run token, Host and Origin checks and security headers; 2,000-character message limit and strict ids; fuzzed parsers; private atomic state files under a lock; phone numbers masked in logs and traces; erasure; pairing lockout; a pinned, frozen-lockfile install. The earlier high finding F-01 (a charge ignoring payments already received) is fixed and tested.

Limits, stated plainly:
- The CLI `--shop` flag is a claim, not authentication. There is no owner login.
- The simulator token stops other web pages, not other programs on the same machine.
- `pnpm audit` covers this app's dependencies, not Omega's.
- Backups made before an erasure are outside it.
- The WhatsApp handler has never run against Meta.

## Known limitations

- The brain is rule-based. Language beyond the supported patterns gets a "Commands" hint or a clarifying question.
- The opt-out check is two regexes, not a classifier, so unusual phrasings can slip through.
- Hinglish parsing is rules: "day after tomorrow" is not parsed, and unusual sentence shapes may not find a name.
- Quiet hours apply only to shops with a timezone. The briefing is built, not sent.
- State is plain JSON files (atomic, locked), not a database.
- Future AGI tracing and evals are not enabled, because platform keys are not available yet. The local trace is observation only, and evals run locally. When tracing is enabled, set `OMEGA_FI_CAPTURE_CONTENT=false` so message text stays out of traces.

More in [EVALS.md](EVALS.md) and [STATUS.md](STATUS.md).

## Repo map

| Path | What is there |
|---|---|
| `shoppilot-app/src/` | App code: brain, parser, firewall, payments, inbox, khata, proof, briefing, gateway, WhatsApp adapter |
| `shoppilot-app/src/ui/`, `public/ui/` | The simulator server and page |
| `shoppilot-app/evals/` | `cases.json`, `cases-v2.json`, `heldout.json`, runner, results |
| `shoppilot-app/test/` | 458 tests |
| `docs/` | UI, security and v2 contracts, threat model, screenshots |
| `scripts/` | `setup.sh`, `security-check.sh` |

Docs: [DEMO.md](DEMO.md) (video script), [SLIDES_OUTLINE.md](SLIDES_OUTLINE.md), [EVALS.md](EVALS.md), [STATUS.md](STATUS.md), [SETUP_LOG.md](SETUP_LOG.md).
