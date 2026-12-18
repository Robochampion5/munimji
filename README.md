# ShopPilot

Repo: https://github.com/Robochampion5/shoppilot

**Track 1: Real business problems.** A WhatsApp assistant for small shop owners that tracks customer payment promises, drafts follow-ups, guards refunds and charges, and asks the owner before anything risky.

## Run the simulator

```sh
./scripts/setup.sh                 # once: clones Omega at the pinned commit, builds it, installs the app
cd shoppilot-app && pnpm ui        # http://127.0.0.1:4173  (add ?present=1 for recording mode)
```

![Owner and customer chats with the inbox](docs/screenshots/chats-and-inbox.png)

| Inbox | Local trace ("Why?") |
|---|---|
| ![Inbox](docs/screenshots/inbox.png) | ![Trace](docs/screenshots/trace.png) |

**This is a local chat simulator. It is not connected to WhatsApp or any network service.** The brain is rule-based, no model is used, and money is sandbox only (the page says so in a badge and an About panel). All names, numbers and amounts in the screenshots are fictional demo data. The server binds to `127.0.0.1` only and uses only `node:http` (no new dependency, no build step, no CDN, no external fonts).

- Left phone: the shop owner's chat. Middle phone: a seeded customer's chat (pick who). Right: the control room (Inbox with Approve and Reject, Khata, local Trace, Evals, Run log). Every bot reply has a "Why?" link that opens its local trace (matched rule, tools called, guard decisions with reasons, record ids, in the order they happened). The trace is observation only and is not Future AGI tracing. When real tracing is enabled later, set `OMEGA_FI_CAPTURE_CONTENT=false` so message content stays out of traces.
- The page has no business logic. Every action calls the same code as the CLI and channel handlers (app, firewall, payments, inbox, khata, proof, briefing). Who is acting is decided on the server: each phone is bound to a paired number, and the shop selector switches which paired owner the owner phone is bound to. Another shop's items cannot be listed, approved or rejected (tests in `test/sim.api.test.mjs`).
- Virtual clock: +1 hour, +1 day, or set a time in the shop's timezone. It never touches the system clock. Moving past 21:00 (shop time) makes an approved follow-up "held"; moving to the next morning sends it.
- "Play demo" resets the data and plays the DEMO.md beats (typing, replies, tab highlights, pause, resume, step, 0.5x/1x/2x). About 2:32 at 1x.
- The Run log tab shows the last computed result at once, with a Re-run button. Evals are read from the newest file in `evals/results/`, not re-run live. The Khata tab trusts payment records, not an order's status label.
- Contract: `docs/UI_CONTRACT.md`.

## The problem

Small shop owners chase late payments by hand over WhatsApp, and they lose track of who promised what and by when. Refunds and card charges are done in a hurry, so a typo or a retry can refund too much or charge a customer twice. An AI helper that acts on its own makes this worse, because one wrong tool call moves real money or messages a customer who asked to be left alone.

## What it does

- **Tracks promises.** A customer says "I will pay $20 for ord-5 by 2026-12-30" and confirms with "yes". ShopPilot stores the promise.
- **Drafts follow-ups.** A nightly job finds overdue promises and drafts a reminder for each. It sends nothing. The owner approves or denies each draft, and only then does it go out.
- **Guards refunds and charges.** The owner can type "refund ord-2 20" or "Please refund $30 on ord-2". The request is checked and queued. Money moves only after the owner approves it, and only in a sandbox ledger.
- **Remembers and forgets.** It stores customer preferences ("do not message me about payments") and can erase a customer with a proof file.

## Honest status

The "brain" is a **rule-based offline stand-in for a language model**. **No model keys, no API keys and no network are needed or used.** WhatsApp is not connected (the adapter exists but is off and was only tested with a fake fetch). Money never moves: payments go to a sandbox ledger file. Everything below runs on a laptop with no accounts.

## Architecture

```
 owner / customer message (CLI `chat`, or WhatsApp webhook when enabled)
          |
   pairing gate ----- unknown number gets a one-time code; owner must approve it
          |
   brain (rule-based, offline) --- parses the message, picks ONE tool call
          |
   default-deny firewall ---- every tool needs a rule; send_message / issue_refund / charge_card are never callable
          |
   tools: lookup_order, lookup_promise, record_promise, request_refund, request_charge, queue_followup ...
          |                                   reads stored records only
   request-time guard ---- whole-cent limits, pending + completed money, duplicate keys
          |
   approval inbox  (pending -> approved | denied -> executed | failed)   <- the owner decides: `approve` / `deny`
          |
   payment saga (journaled, idempotent) ---> sandbox bank + ledger        (Omega durable-task journal)
```

Built on Omega (`@omega/core`, `@omega/memory`, `@omega/gateway`) for the agent loop, tool firewall, durable saga journal, eval runner and memory erasure. Source is in `shoppilot-app/src`; see "Source map" below.

## Safeguards

- **Owner approval before any money moves.** `request_refund` and `request_charge` only queue an inbox item. Nothing runs until `approve <id>`. Follow-up messages work the same way.
- **Never charges twice.** Every payment is a journaled saga keyed by an idempotency key (keyless requests get a key derived from kind, order and amount). A repeated key is blocked, a keyless repeat of a waiting request is refused, and a process killed mid-payment resumes without a second bank call. Demo step 7 kills a charge with SIGKILL and ends with exactly one bank charge.
- **Refund and charge limits in whole cents.** A payment cannot exceed the order total, counting money already moved plus other approved requests and earlier pending ones. The check runs when the request is queued and again at approval. 33.33 + 66.67 on a 100.00 order is allowed; 33.33 + 66.68 is refused.
- **Opt-out respected.** A follow-up is skipped when the customer has a stored do-not-contact preference. Reworded variants match ("Do not message me about payments", "Please stop texting me about money"). It is also skipped for a paid order, a promise not yet due, a pending draft already waiting, and after three follow-ups.
- **Default-deny tools.** The three direct tools (`send_message`, `issue_refund`, `charge_card`) are denied for every role. A customer cannot trigger refunds or charges, even by claiming to be the owner.
- **Sandbox only.** `PAYMENTS_MODE=live` selects an adapter that throws before any call, and requests in that mode are refused. A test proves no network call happens otherwise.

## How the agent avoids hallucinating

Answers and decisions come from stored records read through tools, not from free text. An unknown order or promise id returns not-found (or a refusal) and nothing is queued. Amounts, order ids and keys are parsed in code by a deterministic parser, never inferred. If a message is ambiguous (two orders, no amount, two amounts, refund and charge together), the assistant asks a clarifying question and takes no action. Because the brain is rule-based, there is no model to hallucinate in this build. With a real model later, the same tools, firewall and guards would still bound what it can do.

## Setup from a clean clone

Requirements: git, Node 22 or newer (tested on 25.9.0), pnpm 10.12.1 (`corepack enable && corepack prepare pnpm@10.12.1 --activate`). No API keys.

`vendor/` is gitignored, so Omega is not in this repo. `scripts/setup.sh` clones it, checks out the commit ShopPilot was tested with (`d8e4dbfb`), builds the three packages it links, and installs the app:

```sh
git clone https://github.com/Robochampion5/shoppilot shoppilot && cd shoppilot
./scripts/setup.sh
```

Manual equivalent:

```sh
git clone https://github.com/future-agi/omega vendor/omega
git -C vendor/omega checkout d8e4dbfb847111f078f018ba21dc39003357c0eb
(cd vendor/omega && pnpm install --frozen-lockfile && pnpm --filter @omega/core... --filter @omega/memory... --filter @omega/gateway... build)
(cd shoppilot-app && pnpm install --frozen-lockfile)
```

The Omega cookbooks used as references and their offline test results are in `SETUP_LOG.md`.

## Run it

From `shoppilot-app/`:

```sh
pnpm test     # 454 tests (about 40 s, mostly the 10,000-message fuzz), no keys
pnpm security # security summary table: tests, secret scan, audit, grep checks, PII in logs
pnpm demo     # 14-step offline demo (8 core steps, then a Hinglish day in the life), ends with a RUN LOG
pnpm evals    # 85 offline eval cases (41 original + 44 v2) scored with Omega's evaluate(), then a separate 17-message held-out set
pnpm briefing # the owner's morning briefing for every shop (add --shop shop-1)
```

The demo runs in a throwaway temp dir. Its steps: pairing code, owner approval, promise made and confirmed, nightly follow-up drafted (nothing sent), owner approves and it goes out on the mock channel, over-total refund refused plus a valid refund paid in the sandbox plus a duplicate key refused, a charge killed mid-saga and recovered with one bank charge, and customer memory erased with a proof file. Steps 9 to 14 are a "day in the life" of an INR shop in Hinglish: morning briefing, a Hinglish promise ("main kal 500 bhej dunga"), proof of what the customer said, an owner-requested follow-up (approved, with a labelled sandbox payment link), a payment record approved so the promise becomes kept, and a refund over the order total refused.

## Security

Run `pnpm security` (from `shoppilot-app/`) for a one-table summary: security tests, secret scan, `pnpm audit`, dangerous-API grep, PII in logs, lockfile and pinned Omega commit. Threat model and findings: `docs/THREAT_MODEL.md`. Contract: `docs/SECURITY_CONTRACT.md`.

**What it does**

- Simulator server: binds `127.0.0.1`, checks Host and Origin, no CORS, a random per-run token in a header on every state change, CSP, nosniff, no-referrer, no directory listing, body cap, per-address rate limit.
- Input: messages are limited to 2,000 characters, with control characters, null bytes, bidi overrides and malformed Unicode rejected; ids match a strict pattern; `__proto__`, `constructor` and `prototype` keys are refused in JSON; a per-phone rate limit applies. No `eval`, `Function` or shell with user data anywhere (grep-checked).
- Parsers: fuzzed with 10,000+ random messages and pathological strings (each parse under 50 ms); customer messages never create money actions or inbox entries; no cross-shop data in replies.
- Invariants: a seeded stateful test applies hundreds of random commands, approvals, rejects and clock moves, and checks refunds never exceed collected, no duplicate key executes twice, and every executed item was approved by its own shop's owner. Parallel requests (double click, duplicate key) execute once.
- Charge guard (F-01): a charge may collect at most the order total minus what is already collected (receipts plus completed charges; paid and delivered orders count as fully collected) minus pending charges, checked at request and at approval.
- Data at rest: state directories are `0700`, files `0600`, written atomically (temp file then rename) under a cross-process lock.
- Privacy: phone numbers are masked (last 4 digits) in logs, traces and the run log. Reset wipes chats and traces. `shoppilot erase <customer> --shop <id>` removes the customer's messages, stored promise and receipt source text, memory, trace events, identity link, name and phone, and keeps anonymised order and payment totals.
- WhatsApp handler: stays disabled until all four `WHATSAPP_*` variables are set; every webhook is HMAC-SHA256 checked over the raw body (constant-time) and the verify token is checked on subscription; body size is capped. Tested with made-up secrets only.
- Pairing codes are single-use, expire after 15 minutes, and claiming is locked after 5 wrong codes.
- Supply chain: lockfile committed, `setup.sh` checks out a pinned Omega commit and installs with `--frozen-lockfile`, nothing is piped into a shell, no install scripts.

**What it does not do (known limits)**

- The CLI `--shop` flag is a claim, not authentication, and there is no owner login.
- The simulator token stops other web pages, not other programs on the same machine. Anyone with shell access can read the state directory.
- One open finding needs a money-rule decision (F-01 in the threat model): a charge is not reduced by payments already received, so receipts plus a charge can pass an order's total. It is documented and not changed.
- Backups and exports made before an erasure are outside it. The WhatsApp adapter has never run against Meta.

## Known limitations

All 85 main cases pass. The three old failures (rf-13, rf-15, rf-19) were fixed in Phase 5.1 by changing rules: "order not found" wording, shop scope for every owner command, and no refund on an unpaid order.

**Held-out set** (`evals/heldout.json`, 17 messages written in the phrasing a real owner or customer uses, run before the parser fixes and kept out of the tuning loop): raw **raw 8/17 (47.1%), after fixes 16/17 (94.1%), 1 bad case**. The one failure, ho-14, is a mistake in the case itself: it expects a balance of 260 but the customer owes 285 (two orders), and the app answers 285. The file was left as written. Details in `EVALS.md`.

Other limits:

- The brain is rule-based. Free-form language beyond the supported patterns gets a "Commands" hint or a clarifying question. A real model is the next step and needs a model key (not used here).
- The opt-out check is two regexes (a "stop / do not / never" word plus a contact word), not a classifier, so unusual phrasings can slip through.
- Two different explicit keys with the same amount are not treated as duplicates, since an explicit key states intent. Only keyless repeats are.
- When two pending requests compete for the same order total, the earlier-queued one wins and the later is refused at approval.
- Hinglish parsing is rules. Names work in any case; a name is the word before ne/ka/ko/bola or after remind/proof, so a one-word last name is enough but unusual sentence shapes may not find a name. "day after tomorrow" in English is not parsed. A payment record applies to one order (the customer's open promise order, else the oldest open one, or the order id you name).
- Refunds follow what was collected: an unpaid order with nothing recorded is refused; a part-paid one can be refunded up to the amount collected (owner-recorded receipts plus sandbox charges) minus earlier and waiting refunds. Orders marked paid or delivered count as collected in full (the seed has no ledger rows for them). Quiet hours apply only to shops that have a timezone set. The briefing is built, not sent.
- `approve` and `deny` need `--shop <id>` in the CLI and only act on that shop's items; another shop's item reads "No inbox item". There is no owner login on the CLI, so `--shop` is the caller's claim, not authentication. There is no undo command. The read-only `serve` page needs `--shop <id>` and lists only that shop's pending items.
- A customer asking about someone else's balance (by name, `cust-N` id or phone) is refused with no numbers.
- State is plain JSON files, written atomically under a file lock, so the CLI and the UI server can run together; it is not a database.
- The inbox is ShopPilot's own JSON store, not Omega's PermissionController; promise confirmation is a state machine, not Omega's wait-node workflow; the nightly job is a plain function with once-per-night bookkeeping.
- The WhatsApp adapter has never run against Meta. Future AGI tracing and evals are not enabled, because platform keys are not available yet; the evals here run locally on Omega's eval runner.

## Source map (`shoppilot-app/`)

`src/`: `cli.mjs` (commands), `app.mjs` (wiring, request guard, approve/deny), `brain.mjs` + `parse.mjs` (offline rule-based brain and owner-command parser), `firewall.mjs` (tools and rules), `followup.mjs` (when to nudge, tone, quiet hours), `v2.mjs` (v2 tools), `lang/` (Hinglish and rupee parsing), `khata.mjs`, `reconcile.mjs`, `proof.mjs`, `selfservice.mjs`, `briefing.mjs`, `money.mjs`, `tz.mjs`, `people.mjs`, `inbox.mjs`, `promises.mjs`, `nightly.mjs`, `payments.mjs` (guard and saga), `memory.mjs`, `gateway.mjs` (pairing), `channel.mjs` (mock outbox), `whatsapp.mjs` (off by default), `web.mjs`, `demo.mjs`, `crash-child.mjs`, `trace.mjs` (local trace), `ui/` (simulator: `server.mjs`, `sim.mjs`, `demo-script.mjs`, `start.mjs`) and `public/ui/` (the page). `evals/`: `cases.json`, `cases-v2.json`, `run.mjs`, `results/`. `test/`: payments, firewall, integration, execution guard, parser, follow-up and eval tests. `data/seed.json`: synthetic data.

Further docs: `DEMO.md` (video script), `SLIDES_OUTLINE.md`, `EVALS.md`, `STATUS.md`, `SETUP_LOG.md`.
