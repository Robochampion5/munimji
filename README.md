# Munimji

**Munimji: your shop's WhatsApp accountant. Remembers every promise, never charges twice.**

A WhatsApp-style assistant for small shops that asks the owner before anything risky. Built for WhatsApp, not yet deployed: it runs as a local chat simulator with sandbox money and JSON-file storage.

Repo: https://github.com/Robochampion5/munimji
Demo video: https://drive.google.com/file/d/1GG2t-NtcgVbNzjSXCGgLLrWI5SNDP5PW/view

**At a glance:** Track 1 (Real business problems) · built on [Omega](https://github.com/future-agi/omega), Future AGI's open-source agent framework · runs offline with no keys, accounts or network · money moves only in a sandbox ledger · 497 tests.

![Normal mode: owner and customer chats side by side, Approve and Reject on the queued message, and the Activity log](docs/screenshots/chats-and-inbox.png)

## Judge quick path (about 2 minutes)

Needs git, Node 22 or newer (tested on 25.9.0) and pnpm 10.12.1.

```sh
git clone https://github.com/Robochampion5/munimji munimji && cd munimji
./scripts/setup.sh                 # clones Omega at a pinned commit, builds it, installs the app (about 1 minute)
cd munimji-app && pnpm ui        # open http://127.0.0.1:4173 and press "Play demo"
```

**Expected result:** a Hinglish briefing, a promise with proof, an approved follow-up, a refused over-total refund and a refused duplicate, a crash that ends with exactly one sandbox bank charge. About 1:31 in Normal mode at 1x (1:01 at 1.5x, 0:46 at 2x; the speed buttons sit next to Pause).

If `pnpm` is not found (Node 25 ships without corepack), run `npm install -g pnpm@10.12.1` first.

- **Normal mode** (default): owner chat, customer chat and a plain-language Activity log. The bot answers in short, natural sentences in the language you wrote in (Hinglish or English), with no internal ids; the owner approves or rejects right on the bot's message. Ids and reasons stay visible in the Activity log.
- **Developer mode** (the toggle in the top bar, or `?dev=1`): everything else, including a "Raw replies" switch that shows the bot's original technical replies in the chat. Inbox, Khata, Trace, Evals and Run log tabs, "Why?" on each reply, clock, shop, speed and step controls, morning briefing, and a kill-the-process crash demo.
- Add `?present=1` for recording (larger type). **Full tour** (button next to Play demo, or `?present=1&tour=1`): about 2:30 at 1x (1:40 at 1.5x, 1:15 at 2x). It runs every feature in chat, including rupee parsing, proof, khata aging, reconciliation, quiet hours, a refund approved once and refused as a duplicate, then visits each Developer tab.

Also from `munimji-app/`: `pnpm test` (497 tests), `pnpm demo` (14-step run log), `pnpm evals`, `pnpm security`.

## The problem, and who it is for

Asha runs a small shop. A customer says "bhaiya kal tak 500 bhej dunga" (I will send 500 tomorrow). Tomorrow passes and nobody remembers. Later, in a hurry, Asha types a refund of 5000 on a 600 order. And when her payment app times out she taps "charge" again, and the customer is billed twice. Small shops lose money to exactly these three things, and they run on chat.

| What goes wrong | What Munimji does |
|---|---|
| A promised payment is forgotten | Stores the promise with the customer's exact words as proof. Drafts a polite follow-up when it is overdue. The owner approves each draft. |
| A refund typo | Checks the request against the order total and what is already collected, in the shop's own currency, before it is even queued. |
| A retry charges twice | Every payment is a journaled saga with an idempotency key. The same key never reaches the bank twice, even after a crash. |

An AI that acts on its own would make all three worse. Munimji only proposes. Money and messages move after the owner approves.

The simulator uses **fictional data only** (invented shops, customers and amounts). Three scenarios you can replay with "Play demo":

1. **A customer promises to pay and goes quiet.** Rahul types "bhaiya kal tak 500 bhej dunga", then "haan". The amount and date are worked out in code. The owner asks "Rahul ne kya bola tha?" and gets his exact words back. *(Beat: Promise in Hinglish)*
2. **The owner types a refund in a hurry.** "ord-34 ka 5000 wapas kar do" on a ₹600 order is refused at once, in rupees: "₹5000, Rahul ke order total ₹600 se zyada hai". *(Beat: Over-total refund)*
3. **"Priya ka kitna baaki hai?"** The owner gets the balance with ageing. A customer can ask only about their own balance. *(Beats: Payment record, Khata)*

| Customer promise and proof | Hinglish owner chat | Refused refund, in rupees |
|---|---|---|
| ![Customer chat with Rahul's Hinglish promise and the Activity log](docs/screenshots/customer-promise-and-proof.png) | ![Owner chat in Hinglish: payment note, balance answer, Activity log](docs/screenshots/owner-chat-hinglish.png) | ![A refund of 5000 refused because the order total is 600, shown in the owner chat and Activity log](docs/screenshots/refund-refused-rupees.png) |

## How this maps to the judging criteria

| Criterion | Evidence |
|---|---|
| Real problem and value | Forgotten promises, refund typos and double charges are everyday losses for small shops that run on chat. See "The problem" above. Hinglish and rupees are built in. |
| Works live end to end | `pnpm ui`, then "Play demo": chat, approval, guard refusals, virtual clock with quiet hours, crash and resume, all against the real code paths (no mocked replies). `pnpm demo` runs the same story in the terminal and ends with 14 of 14 PASS. |
| Does not hallucinate | Answers come from stored records read through tools. Unknown ids return not-found. Amounts are parsed in code. No model in this build. See [How the agent avoids hallucinating](#how-the-agent-avoids-hallucinating). Scored by 85 main evals and 17 held-out cases ([EVALS.md](EVALS.md)). |
| Agent design | Default-deny tool firewall, request-time guard, approval inbox, journaled payment saga, pairing gate. See [Agent design](#agent-design). |
| Future AGI usage (bonus) | Built on Omega: agent loop, tool firewall, durable saga journal, eval runner, memory erasure. **Optional Future AGI tracing and evals:** with keys in `.env`, messages, brain proposals, firewall and guard decisions and approvals are traced, and `pnpm evals` publishes all 102 cases to the portal. Without keys nothing is sent. See [Future AGI](#future-agi). |

## Screenshots

All data is fictional.

| Khata with ageing (Developer mode) | Eval scores | Run log |
|---|---|---|
| ![Khata tab: open balances with 0-7, 8-30 and 30+ day ageing](docs/screenshots/khata-aging.png) | ![Evals tab: 85 of 85 main, 16 of 17 held-out](docs/screenshots/evals-scores.png) | ![Run log tab: 14 of 14 steps passed](docs/screenshots/run-log-14-of-14.png) |

![Developer mode: control room tabs, Why? links, clock and shop controls](docs/screenshots/developer-mode.png)

## What it does

| Feature | In one line |
|---|---|
| Promises | Captures "I will pay X by date" in English or Hinglish, asks the customer to confirm, stores their exact words. |
| Follow-ups | A nightly job drafts a reminder per overdue promise. Tone adapts, quiet hours (21:00 to 09:00 shop time) hold messages, nothing is sent until the owner approves. |
| Refund and charge guards | Checked at request time and again at approval, then queued. Sandbox only. |
| Hinglish and rupees | "bhaiya kal tak 500 bhej dunga", "Priya ne 300 bheje", ₹ amounts, each shop's currency and timezone. |
| Khata | Open balances per customer with 0-7, 8-30 and 30+ day ageing, built from payment records. |
| Reconciliation | An owner-recorded payment is queued, approved, and marks the promise kept. It moves no money. |
| Proof | "Rahul ne kya bola tha?" (or `proof Rahul`) quotes what the customer actually said and when. |
| Morning briefing | Due today, overdue and top debtors, in the owner's language. Built, not sent. |
| Customer self-service | A customer sees only their own balance. Asking about someone else is refused with no numbers. |
| Erasure | `erase <customer> --shop <id>` removes messages, memory, traces and identity, and writes a proof file. Anonymised totals stay. |

## Why it is safe

| Safeguard | How it works | Tested in |
|---|---|---|
| Owner approval before money moves | `request_refund` and `request_charge` only queue an inbox item. Nothing runs until the owner approves. | `integration`, `execguard`, `phase52` |
| Never charges twice | Journaled saga with an idempotency key. A repeated key is blocked, and a process killed mid-payment resumes with one bank call. | `payments`, `execguard`, `security.races` |
| Whole-unit limits | A refund cannot exceed what was collected. A charge cannot exceed the order total minus what is already collected (receipts and completed charges) minus pending charges. Checked at request and at approval, in whole units. | `payments`, `payments.charge-guard`, `security.invariants` |
| Default-deny tools | `send_message`, `issue_refund` and `charge_card` are denied for every role. A customer cannot trigger a refund by claiming to be the owner. | `firewall`, `security.channel` |
| Opt-out respected | A stored "do not message me" preference skips follow-ups, including reworded variants. | `followup`, `followup2` |
| Sandbox only | `PAYMENTS_MODE=live` selects an adapter that throws before any call. | `payments` |
| Shop scoping | An owner can list, approve and reject only their own shop's items. Another shop's item reads "No inbox item". | `phase52`, `sim.api` |

## How the agent avoids hallucinating

Every answer and decision comes from stored records read through tools, never from free text: an unknown order or promise id returns not-found and nothing is queued, and "proof" quotes the customer's saved words. Amounts, dates, order ids and idempotency keys are parsed by a deterministic parser in code, never inferred. When a message is ambiguous (two orders, no amount, a refund and a charge together) the assistant asks a clarifying question and acts on nothing. A request that would be unsafe is refused by a guard in code, with the reason shown. This build has no language model at all, so there is nothing to make things up; if a model is added later, the same tools, firewall and guards still bound what it can do.

## Agent design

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

**From Omega:** the agent loop, the default-deny tool firewall, the durable saga journal, the eval runner and memory erasure. `scripts/setup.sh` clones Omega at pinned commit `d8e4dbfb` (it is not vendored here).
**Cookbooks that inspired it (all run offline, see [setup log](docs/design/SETUP_LOG.md)):** 12 approval-gated ops agent, 13 durable approval inbox, 14 default-deny tool firewall, 24 cross-session user profile, 30 GDPR erasure, 38 wait for customer reply, 41 nightly scheduled agent, 42 payment saga, 55 regression and trajectory evals, 63 Slack and WhatsApp handlers, 65 pairing-gated bot.

## Future AGI

Tracing and eval upload are optional, and off unless both `FI_API_KEY` and `FI_SECRET_KEY` are in `.env` (gitignored; see `.env.example`). Without them the app sends nothing to Future AGI.

- **Every message is traced** to the project `munimji`: message → brain proposal → firewall → tool → guard. The owner's approval or rejection is its own `owner decision` trace, linked to the message by `munimji.inboxId`. Two exceptions: a stranger's pairing exchange (its reply holds a one-time code) and messages rejected as too long or unreadable.
- **Eval results are uploaded** by `pnpm evals`: **85/85 main** (`munimji-evals-main`) and **16/17 held-out** (`munimji-evals-heldout`).
- **The pass/fail checks are our own, not Future AGI's scoring.** Our code decides each case. The portal's `munimji_case_passed` score only compares that verdict with "pass", so it displays our result and is not an independent grade.

| Message traces | A refused refund |
|---|---|
| ![Future AGI trace list for the munimji project: owner messages, customer messages and owner decisions](docs/screenshots/portal-traces.png) | ![Opened trace for "refund ord-34 5000 demo-big-1" with the guard step selected, showing decision refused](docs/screenshots/portal-refund-refused.png) |
| Each row is one message or one owner decision. | The guard's output is `"decision": "refused"`: ₹5000 is more than the ₹600 order total. The green "Passed" badge is the portal's label for the step, not our decision. |

| Main evals: 85/85 | Held-out evals: 16/17 |
|---|---|
| ![Portal table of the main eval run, all 85 cases at 100 percent for munimji_case_passed](docs/screenshots/portal-evals-main.png) | ![Portal table of the held-out eval run, 16 cases at 100 percent and ho-14 at 0 percent](docs/screenshots/portal-evals-heldout.png) |
| One run, both pages of the table joined (50 + 35 cases). | The one failure is ho-14, whose expected value is wrong in the case itself. |

Limits:

- Phone numbers are masked, but **customer names and message text are sent** (cut to 200 characters in message traces). Set `OMEGA_FI_CAPTURE_CONTENT=false` to leave inputs and outputs out.
- **Erasing a customer cannot delete traces already sent** to Future AGI.
- The platform allows 300 evals an hour. If an upload stops early, it prints the `pnpm evals --resume <run time>` command that finishes it.

## TrajectDB (optional)

[TrajectDB](https://github.com/future-agi/trajectdb) is Future AGI's open-source trace database (Apache-2.0). Run it on your own machine and Munimji keeps a local copy of its traces there, can explain a refusal step by step, and deletes a customer's traces when you erase them. It is off unless `TRAJECTDB_URL` is set, and only `127.0.0.1` or `localhost` is accepted. It needs no Future AGI keys. If it is down or slow, the shop's chat carries on as normal.

```bash
# Install (tested with v1.12.0; needs ~/.local/bin on your PATH) and start it
curl -fsSL https://raw.githubusercontent.com/future-agi/trajectdb/v1.12.0/scripts/install.sh -o install-trajectdb.sh
TRAJECTDB_VERSION=v1.12.0 bash install-trajectdb.sh
TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1 trajectdb serve --data ~/munimji-traces --bind 127.0.0.1:4318 --grpc-bind 127.0.0.1:4317

# In another terminal, from munimji-app/
export TRAJECTDB_URL=http://127.0.0.1:4318
pnpm demo
pnpm explain ord-34
```

Real output after `pnpm demo`:

```
Refusal 1 of 1 for ord-34 in shop-in (2026-12-23 18:53 UTC)
  1. Message: the owner wrote "refund ord-34 5000 demo-big-1"
  2. Brain proposal: use "request refund" (order ord-34, amount 5000, request key demo-big-1)
  3. Firewall: allowed "request refund", because this role may use it
  4. Tool: ran "request refund"
  5. Guard: refused "request refund". Reason: refund of ₹5000 exceeds the order total of ₹600
  Reply sent: "Refused: refund of ₹5000 exceeds the order total of ₹600"
```

It always answers for one shop. If two shops have refusals for the same order id, it asks for `--shop <shop-id>`.

**Erasing a customer** (`node src/cli.mjs erase <customer-id> --shop <shop-id>`) with `TRAJECTDB_URL` set also deletes their traces in that shop, found by customer id, name and phone, and then checks that none are left. If TrajectDB is unreachable or traces remain, it says the customer was **not** erased, leaves the local record unchanged and exits with an error, so you can fix it and run it again.

Limits:

- **Erasure covers this local copy only, not traces already in the Future AGI portal.**
- If `TRAJECTDB_URL` is not set when you erase, the traces in TrajectDB are not touched.
- **Text on disk:** after the delete, erase asks TrajectDB to clean its own files too. In our tests on v1.12.0, with TrajectDB started as above, the customer's name and message text were no longer found anywhere in the data folder (including `wal_archive/`, `pitr_base/` and compressed blocks), also after a restart, and other customers' traces were unchanged. This is a cleanup we tested, not a promise that nothing can ever be recovered from the disk.
- That needs `TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1`. Without it the text stays in `wal_archive/`, and Munimji cannot tell whether it is set. The setting also means TrajectDB keeps almost no history for point-in-time recovery.
- If a cleanup step fails, erase says "deleted, but text may still be on disk". Run the same erase again to retry.
- **Not covered:** backups, exports or copies of the data folder.
- Phone numbers are masked, but names and message text are stored. `OMEGA_FI_CAPTURE_CONTENT=false` leaves them out here too, and then `pnpm explain` cannot show the message or the reason.

## Evals

Scored locally with Omega's eval runner (judges: `output.contains`, `tool.called`, `tool.not_called`, plus a check of the queued inbox record). Cases were never edited to fit the code.

| Suite | Result by stage |
|---|---|
| Original 41 cases | 20/41 before fixes, 26/41 after the request-time guard, 38/41 after Phase 3 |
| 85 cases (41 original + 44 v2) | 41/85 before v2 code, 82/85 after v2, **85/85** after hardening |
| Held-out, 17 unseen phrasings | raw 8/17, **16/17** after fixes |

The one held-out failure, ho-14, is a mistake in the case (it expects 260, the customer owes 285) and was left as written. No money moves during evals. Details and the worst failures: [EVALS.md](EVALS.md).

## Built for WhatsApp, not yet deployed

The adapter has **never run against Meta**. It is off by default and was tested only with a fake fetch.

| Already in place | Still needed before real use |
|---|---|
| Channel adapter and pairing flow (one-time codes, 15-minute expiry, lockout after 5 wrong codes) | Meta WhatsApp Cloud API setup and a verified business number |
| HMAC-SHA256 webhook verification over the raw body, verify-token check, message and body size limits | Message templates for messages the bot starts (briefing, follow-ups); to be confirmed against Meta's current rules |
| Sandbox ledger and idempotent payment saga | A real payment provider that honours the same idempotency keys |
| Handler tests with a fake fetch and made-up secrets | Owner authentication: the CLI `--shop` flag is a claim, not a login |
| State in JSON files, written atomically under a lock | A database with transactions, backups and per-shop access control. JSON files are fine for a demo and one shop, not for real multi-shop use |
| Local trace and Activity log | Monitoring, and optionally a real model for free-form language |

## Security

Run `pnpm security` from `munimji-app/` for a one-table summary (security tests, secret scan, `pnpm audit`, dangerous-API grep, PII in logs, lockfile, pinned Omega). Threat model and findings: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

In place: loopback-only server with a per-run token, Host and Origin checks and security headers; 2,000-character message limit and strict ids; fuzzed parsers; private atomic state files under a lock; phone numbers masked in logs and traces; erasure; pairing lockout; a pinned, frozen-lockfile install. Developer mode changes only what the page shows, not any server check.

Limits, stated plainly:
- The CLI `--shop` flag is a claim, not authentication. There is no owner login.
- The simulator token stops other web pages, not other programs on the same machine.
- `pnpm audit` covers this app's dependencies, not Omega's.
- Backups made before an erasure are outside it.

## Known limitations

- The brain is rule-based. Language beyond the supported patterns gets a "Commands" hint or a clarifying question.
- The opt-out check is two regexes, not a classifier, so unusual phrasings can slip through.
- Hinglish parsing is rules: "day after tomorrow" is not parsed, and unusual sentence shapes may not find a name.
- Quiet hours apply only to shops with a timezone. The briefing is built, not sent.
- Phone masking plays safe: a number with no currency sign right before a date (`400 2026-12-15`) is still masked in traces and the Activity log.

## Repo map and docs

| Path | What is there |
|---|---|
| `munimji-app/src/` | Brain, parser, firewall, payments, inbox, khata, proof, briefing, gateway, WhatsApp adapter |
| `munimji-app/src/ui/`, `public/ui/` | The simulator server and page |
| `munimji-app/evals/` | `cases.json`, `cases-v2.json`, `heldout.json`, runner, latest results |
| `munimji-app/test/` | 497 tests |
| `docs/` | Threat model, screenshots, and `design/` (contracts and build notes) |
| `scripts/` | `setup.sh`, `security-check.sh`, `contrast.mjs` |

Docs: [DEMO.md](DEMO.md) (video script) · [EVALS.md](EVALS.md) · [slides outline](docs/design/SLIDES_OUTLINE.md) · [status](docs/design/STATUS.md) · [setup log](docs/design/SETUP_LOG.md) · [UI contract](docs/design/UI_CONTRACT.md).
