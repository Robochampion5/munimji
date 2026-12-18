# ShopPilot

ShopPilot is a WhatsApp assistant for small shop owners. It tracks customer payment promises, drafts follow-ups, guards refunds and charges, and asks the owner before anything risky.

**This is Phase 0-1, offline only.** No API keys, no real model calls, no real WhatsApp, no real money, no Future AGI tracing or evals. Charges and refunds go to a sandbox ledger file. The "brain" is rule-based.

## Setup from a clean clone

ShopPilot uses Omega (`./vendor/omega`). It is not a submodule. The `vendor/` folder is gitignored, so clone and build Omega yourself:

```sh
git clone <this-repo> shoppilot && cd shoppilot
git clone <omega-repo-url> vendor/omega    # then build it with pnpm 10.12.1
cd shoppilot-app
pnpm install        # links @omega/core, @omega/memory, @omega/gateway from ../vendor/omega/packages
pnpm test           # 28 tests, about 2 s, no keys needed
pnpm evals          # 41 offline eval cases, see EVALS.md
pnpm demo           # offline end-to-end run
```

Requirements: node 22 or newer (verified on v25.9.0), pnpm 10.12.1, git. The Omega cookbooks and their tests are logged in `SETUP_LOG.md`.

Phase 1 needs no `.env`. When you need WhatsApp values, copy `.env.example` to `shoppilot-app/.env`. The CLI loads `.env` from the current directory and from the project root. Both paths are gitignored.

## Offline demo

`pnpm demo` (same as `node src/cli.mjs demo`) runs in a throwaway temp dir, not in `.state`. It prints eight steps and ends with a RUN LOG (one PASS/FAIL line per step):

1. A stranger messages the bot and gets a pairing code.
2. The owner approves the code.
3. A customer makes a $20 promise due 2026-12-18 and confirms it.
4. The nightly job on 2026-12-20 finds overdue promises and drafts follow-ups. Nothing is sent. A second run the same night is skipped.
5. The owner approves one follow-up. It goes to the mock channel.
6. A $60 refund on a $45 order is refused. A $40 refund is approved and paid in the sandbox. A second request with the same idempotency key is refused.
7. A $50 charge is killed with SIGKILL right after the sandbox bank call. The retry is `in_flight`, recovery resumes it, and a further retry is `duplicate_blocked`. The bank holds one charge.
8. Customer memory is written, then erased, and a proof file is written.

## CLI

Run commands from `shoppilot-app/`. Set `SHOPPILOT_STATE` to a directory outside the repo while you experiment. The examples below assume that.

```sh
export SHOPPILOT_STATE=/tmp/shoppilot-try
node src/cli.mjs seed                          # load data/seed.json (3 shops, 20 customers, 30 orders, 10 promises, 5 refund requests)
node src/cli.mjs inbox [--status refused]      # list inbox items (default: pending)
node src/cli.mjs approve inb-1                 # run a pending item: send a follow-up, or run a sandbox payment
node src/cli.mjs deny inb-4                    # deny a pending item
node src/cli.mjs nightly [--now 2026-12-21T02:00:00Z]   # overdue job, at most once per day
node src/cli.mjs pair list                     # pending pairing codes
node src/cli.mjs pair approve FUNFGX --customer cust-2  # link a stranger's number to a customer
node src/cli.mjs chat 15550000001 "refund ord-2 60 key-1"   # offline inbound message, same path as WhatsApp
node src/cli.mjs chat 15550001002 "I will pay $20 for ord-5 by 2026-12-30"
node src/cli.mjs chat 15550001002 "yes"       # confirms the latest pending promise
node src/cli.mjs erase cust-2                  # customer id, phone, or name; writes a proof file
node src/cli.mjs serve [--port 8787]           # read-only pending-approvals page on 127.0.0.1
node src/cli.mjs whatsapp [--port 8788]        # webhook server; prints missing vars and exits 1 until configured
node src/cli.mjs demo                          # same as pnpm demo
```

Chat syntax: owners send `refund <ord-id> <amount> <idempotencyKey>` or `charge <ord-id> <amount> <idempotencyKey>`. Anything else from an owner gets the command help. Customers send `I will pay $<amount> for <ord-id> by <YYYY-MM-DD>`, `yes`, or `I prefer ...`.

Environment variables:

- `SHOPPILOT_STATE`: state directory. Default is `shoppilot-app/.state`, which is gitignored.
- `SHOPPILOT_NOW`: ISO time used as "now" for all commands. `--now` overrides it.
- `PAYMENTS_MODE`: unset means sandbox. Only `live` is special, and it has no processor (see Safety model).
- `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`: all four are needed to enable WhatsApp.

Nightly cron line (02:00 daily, output appended to a log):

```sh
0 2 * * * cd /path/to/shoppilot/shoppilot-app && SHOPPILOT_STATE=/path/to/state node src/cli.mjs nightly >> /path/to/state/nightly.log 2>&1
```

The job is safe to repeat: `nightly.json` records `lastEpoch`, so later runs the same day do nothing.

## Architecture (`shoppilot-app/src`)

- `cli.mjs`: command entry point. Loads `.env` from the current directory and the project root if present.
- `app.mjs`: wires state, inbox, payments, memory, promises and the channel. `approve` and `deny` live here. Refund and charge requests get a fast check before queueing.
- `store.mjs`: state directory and JSON / JSONL helpers.
- `brain.mjs`: rule-based stand-in for the model. Runs through `runAgent`, so the firewall applies.
- `firewall.mjs`: `RULES` table and default-deny authorizer for every tool.
- `gateway.mjs`: pairing gate. Owners are linked from seed data. Strangers get a code.
- `inbox.mjs`: approval inbox. Items go pending, then approved or denied, then executed or failed. Refused items are stored at queue time.
- `promises.mjs`: promise store (`pending_confirmation`, `confirmed`, `overdue`).
- `nightly.mjs`: overdue job. Drafts at most three follow-ups per promise.
- `payments.mjs`: payment guard (`checkPayment`), sandbox adapter, and the journaled saga.
- `memory.mjs`: customer preferences and erasure with proof.
- `channel.mjs`: mock outbound channel. Writes `outbox.jsonl`.
- `whatsapp.mjs`: WhatsApp webhook server. Disabled until all four vars are set.
- `web.mjs`: read-only pending-approvals page.
- `demo.mjs`, `crash-child.mjs`: offline demo, and the crash injector the demo and tests use.
- `data/seed.json`: synthetic data. See `data/README.md`.
- `test/`: `firewall.test.mjs`, `payments.test.mjs`, `integration.test.mjs`.

## Safety model

- **Default-deny firewall.** Every tool needs a `RULES` entry, or it is denied. `send_message`, `issue_refund` and `charge_card` are always denied. Money and messages only go through `request_refund`, `request_charge` and `queue_followup`, which queue items.
- **Approval inbox.** Follow-ups, refunds and charges never run on their own. Only `shoppilot approve <id>` runs them.
- **Payment guard.** Refunds or charges over the order total are refused, and again inside the saga. A repeated idempotency key is blocked, including after a crash.
- **Sandbox only.** The only adapter in Phase 1 writes to `payments/bank.jsonl`. `PAYMENTS_MODE=live` selects a live adapter that throws `PaymentsLiveDisabled` before any call. A payment request in live mode is refused with that reason, so the item ends as `failed` with a clear message. A test proves no network call happens unless `PAYMENTS_MODE=live` is set.
- **WhatsApp off by default.** It stays disabled until all four `WHATSAPP_*` vars are set. Every POST is checked for an HMAC signature before decoding (bad signature returns 401). The GET challenge is checked against the verify token (wrong token returns 403).
- **Pairing gate.** An unknown number gets a one-time code. The agent does not run for it until the owner runs `pair approve`.

## Known shortcuts

- Plain JSON files, not SQLite. No file locking, so run one process at a time.
- Rule-based offline brain (`brain.mjs`), not an LLM.
- Promise confirmation is a state machine (`pending_confirmation` to `confirmed` on "yes"), not the Omega wait-node workflow from cookbook 38.
- The nightly job is a plain function with `lastEpoch` bookkeeping, not `omega durable-task due-run`.
- The inbox is our own JSON store, not Omega's PermissionController.
- Ledger settled totals are not used in the fast check. The saga re-checks them at execution.

Future AGI tracing and evals are Phase 2 and are not in this repo yet.
