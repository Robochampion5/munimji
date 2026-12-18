# ShopPilot status: Phase 0-2 (offline)

## What passed
- Phase 0/1 (commit `ef6a811`): environment verified, all 11 reference cookbooks pass (91 tests), core product built. Detail in `SETUP_LOG.md`.
- `cd shoppilot-app && pnpm test`: **28 tests, 0 failures** (25 from Phase 1 plus 3 for the evals: date ordering in `cases.json`, the whole-cent payment rule, the fixed eval cases pass and no money moves).
- `pnpm demo`: all 8 steps pass and the run now ends with a RUN LOG, one PASS/FAIL line per step, computed from what happened.
- Evals (`pnpm evals`, detail in `EVALS.md`): 41 cases scored through Omega's `evaluate`. After the one fix: **26/41 (63.4%)**, up from 20/41 (48.8%). No money moved during evals.

## What failed
- 15 of 41 eval cases still fail, deliberately not fixed (the brief allowed one fix). Causes, from `EVALS.md`:
  - the offline rule-based brain only parses `refund ord-N amount key`, so natural phrasing and negative amounts are not understood (8 cases). A real model removes most of this; it needs a model key.
  - follow-ups ignore a paid order and do-not-contact preferences (3 cases)
  - two "not found" wording mismatches, no shop-scope check on owner refunds, and refunds allowed on an unpaid order (4 cases)
- The earlier deviations stand: JSON files, rule-based brain, no file locking, WhatsApp only tested with a fake fetch, `PAYMENTS_MODE=live` throws. Nothing was pushed.

## Who did what
- Subagent A (haiku): cookbook verification, `SETUP_LOG.md`.
- Subagent B (haiku): seed data in `shoppilot-app/data/`.
- Subagent C (haiku): `test/payments.test.mjs`, `test/firewall.test.mjs`.
- Subagent D (haiku): `README.md`.
- Subagent E (haiku): first draft of the 30 eval cases. You then edited the file: dates, stronger assertions, 11 more cases (41 total). I did not change any case after that.
- Me (Sonnet): everything in `src/`, `evals/run.mjs` and the results, the follow-up refactor (`src/followup.mjs`), the one fix, the demo run log, `EVALS.md`, this file, and review of every subagent result.

## Needed from you next
- Which of the 15 failures to fix next. My suggestion is the follow-up rules (paid order, opt-out), the shop-scope check and the unpaid-refund rule: small rule changes, no keys. The parser failures are best solved by a real model.
- Future AGI keys for the Future AGI step (none used or stored; nothing added to `.env`).
- A model key if the rule-based brain should become a real model, and `WHATSAPP_*` values plus a public HTTPS URL to enable WhatsApp. I will ask before turning either on.
- `vendor/omega/.env` was never read. Nothing pushed, no GitHub repo created.
