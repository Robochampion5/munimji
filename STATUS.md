# ShopPilot status: Phase 0 + Phase 1 (offline)

## What passed
- Environment (Step 1): node 25.9.0, pnpm 10.12.1, git, gh present; Omega built. All 11 reference cookbooks (12, 13, 14, 24, 30, 38, 41, 42, 55, 63, 65) run and pass their tests offline: 91 tests, 0 failures. Detail in `SETUP_LOG.md`.
- `cd shoppilot-app && pnpm test`: 25 tests, 0 failures (payment guard, saga crash recovery, no-network guarantee, firewall rules, approval flow, nightly idempotence, pairing, WhatsApp signature check, erasure proof).
- `pnpm demo` runs end to end with no keys: promise made and confirmed -> overdue -> follow-up drafted -> owner approves -> sent to MockChannel; refund over order total refused and shown; duplicate refund key blocked; charge process SIGKILLed mid-saga then re-driven with exactly one sandbox bank charge; erasure writes a proof file.

## What failed / deviations
- Nothing failed. `node --test test/` does not work on Node 25 (directory arg), so the script uses a glob.
- Deliberate simplifications (also listed in README): JSON files instead of SQLite; offline rule-based brain (functionModel) instead of an LLM; promise confirmation is a state machine, not cookbook 38's wait-node workflow; nightly job is a plain function with `lastEpoch` bookkeeping, not `omega durable-task due-run`; the inbox is our own JSON store, not Omega's PermissionController; the web page is read-only (approve/deny stay in the CLI); no file locking (one process at a time).
- WhatsApp adapter is built on cookbook 63's gateway pieces but only exercised with a fake fetch; never run against Meta.
- `PAYMENTS_MODE=live` has no processor behind it in Phase 1 and throws. I did not set it.

## Who did what
- Subagent A (haiku): Step 1 cookbook verification, wrote `SETUP_LOG.md`.
- Subagent B (haiku): seed data, `shoppilot-app/data/` (3 shops, 20 customers, 30 orders, 10 promises, 5 refunds). I checked counts and edge cases.
- Subagent C (haiku): `test/payments.test.mjs`, `test/firewall.test.mjs` (18 tests). Found the Node 25 test-script problem.
- Subagent D (haiku): `README.md`.
- Me (Sonnet): all of `src/` (channel, pairing gate, inbox, saga, firewall, memory/erasure, nightly, CLI, web), `test/integration.test.mjs`, integration and review of every subagent result.

## Needed from you next
- Phase 2 needs your Future AGI keys (none used or stored). Nothing has been added to `.env`.
- Decide whether Phase 2 should replace the rule-based brain with a real model (needs a model key) and whether to enable real WhatsApp (needs WHATSAPP_* values and a public HTTPS URL).
- `vendor/omega/.env` exists in the cloned repo; I did not read it. `vendor/` is gitignored here.
- Nothing pushed; no GitHub repo created.
