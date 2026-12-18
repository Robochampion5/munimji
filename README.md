# ShopPilot

Repo: https://github.com/Robochampion5/shoppilot

**Track 1: Real business problems.** A WhatsApp assistant for small shop owners that tracks customer payment promises, drafts follow-ups, guards refunds and charges, and asks the owner before anything risky.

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
(cd shoppilot-app && pnpm install)
```

The Omega cookbooks used as references and their offline test results are in `SETUP_LOG.md`.

## Run it

From `shoppilot-app/`:

```sh
pnpm test     # 52 tests, a few seconds, no keys
pnpm demo     # 8-step offline demo, ends with a RUN LOG (one PASS/FAIL line per step)
pnpm evals    # 41 offline eval cases scored with Omega's evaluate(); prints pass rate and per-category scores
```

The demo runs in a throwaway temp dir. Its steps: pairing code, owner approval, promise made and confirmed, nightly follow-up drafted (nothing sent), owner approves and it goes out on the mock channel, over-total refund refused plus a valid refund paid in the sandbox plus a duplicate key refused, a charge killed mid-saga and recovered with one bank charge, and customer memory erased with a proof file.

### Try the CLI

```sh
export SHOPPILOT_STATE=/tmp/shoppilot-try          # keep experiments out of the repo
node src/cli.mjs seed                              # 3 shops, 20 customers, 30 orders, 10 promises, 5 refund requests
node src/cli.mjs chat 15550000001 "refund ord-2 60 key-1"     # owner message; ends up queued or refused, never paid
node src/cli.mjs chat 15550000001 "Please refund \$30 on ord-3"  # keyless: key is derived
node src/cli.mjs inbox                             # pending items (add --status refused to see refusals)
node src/cli.mjs approve inb-2                     # the queued $30 refund (inb-1 was refused); runs in the sandbox
node src/cli.mjs deny inb-3                        # deny any other pending item
node src/cli.mjs nightly --now 2026-12-21T02:00:00Z   # drafts follow-ups; at most once per day
node src/cli.mjs erase cust-2                      # erase a customer, writes a proof file
node src/cli.mjs serve                             # read-only pending-approvals page on 127.0.0.1:8787
```

Owner chat accepts `refund ord-N 20 key`, `Please refund $30 on ord-N`, `charge ord-N for $50`, and negative or zero amounts (which are refused by the guard). Customers send `I will pay $<amount> for <ord-id> by <YYYY-MM-DD>`, `yes`, or `I prefer ...`. Optional env: `SHOPPILOT_STATE`, `SHOPPILOT_NOW`. `.env.example` lists the WhatsApp variables; none are needed, and `PAYMENTS_MODE` must stay unset.

## Evals

41 cases (promise follow-ups, refund decisions, duplicate charges), each with its order record as source context. They run through Omega's eval mechanism (`createOmega(...).evaluate`, cookbook 55) with no model: tool-call judges plus a check of the queued inbox record. Cases were written before scoring and were never edited to fit the code; fixes changed rules.

| | Baseline | After fix 1 (request-time money guard) | After fix 2 (execution guard, follow-up rules, parser) |
|---|---|---|---|
| Pass rate | 20/41 (48.8%) | 26/41 (63.4%) | **38/41 (92.7%)** |
| promise_followup | 9/13 | 9/13 | 13/13 |
| refund_decision | 8/19 | 11/19 | 16/19 |
| duplicate_charge | 3/9 | 6/9 | 9/9 |

No money moved during any eval run. Detail, causes and raw results: `EVALS.md`, `shoppilot-app/evals/results/`.

## Known limitations

Still failing evals (3 of 41):

| Case | Why it fails |
|---|---|
| rf-13 | Refund on a non-existent order is refused, but the reason says "unknown order" where the case expects "not found". |
| rf-15 | An owner of shop-1 can queue a refund on a shop-2 order. Nothing checks which shop the owner belongs to. |
| rf-19 | A refund on an unpaid order is queued, because the guard never reads the order status. |

Other limits:

- The brain is rule-based. Free-form language beyond the supported patterns gets a "Commands" hint or a clarifying question. A real model is the next step and needs a model key (not used here).
- The opt-out check is two regexes (a "stop / do not / never" word plus a contact word), not a classifier, so unusual phrasings can slip through.
- Two different explicit keys with the same amount are not treated as duplicates, since an explicit key states intent. Only keyless repeats are.
- When two pending requests compete for the same order total, the earlier-queued one wins and the later is refused at approval.
- State is plain JSON files with no file locking: run one process at a time.
- The inbox is ShopPilot's own JSON store, not Omega's PermissionController; promise confirmation is a state machine, not Omega's wait-node workflow; the nightly job is a plain function with once-per-night bookkeeping.
- The WhatsApp adapter has never run against Meta. Future AGI tracing and evals are not enabled, because platform keys are not available yet; the evals here run locally on Omega's eval runner.

## Source map (`shoppilot-app/`)

`src/`: `cli.mjs` (commands), `app.mjs` (wiring, request guard, approve/deny), `brain.mjs` + `parse.mjs` (offline rule-based brain and owner-command parser), `firewall.mjs` (tools and rules), `followup.mjs` (when to nudge), `inbox.mjs`, `promises.mjs`, `nightly.mjs`, `payments.mjs` (guard and saga), `memory.mjs`, `gateway.mjs` (pairing), `channel.mjs` (mock outbox), `whatsapp.mjs` (off by default), `web.mjs`, `demo.mjs`, `crash-child.mjs`. `evals/`: `cases.json`, `run.mjs`, `results/`. `test/`: payments, firewall, integration, execution guard, parser, follow-up and eval tests. `data/seed.json`: synthetic data.

Further docs: `DEMO.md` (video script), `SLIDES_OUTLINE.md`, `EVALS.md`, `STATUS.md`, `SETUP_LOG.md`.
