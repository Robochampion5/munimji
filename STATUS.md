# ShopPilot status: Phase 0-3 (offline)

## What passed
- Phase 0/1 (commit `ef6a811`) and Phase 2 (`53fb285`): environment, 11 cookbooks, core product, eval harness. Detail in `SETUP_LOG.md` and `EVALS.md`.
- Phase 3, `cd shoppilot-app && pnpm test`: **52 tests, 0 failures** (28 before, plus 4 execution-guard, 11 parser, 9 follow-up).
- `pnpm demo`: RUN LOG 8/8 steps PASS.
- `pnpm evals`: **38/41 (92.7%)**, mean 0.990. Before / after Phase 2 / after Phase 3: 20 / 26 / 38 passes. `cases.json` was not edited. No money moved during evals.
- Phase 3 changes: (1) `pay()` refuses when ledger money plus other approved requests, or pending ones queued earlier, would pass the order total; (2) follow-up skips on a paid order and on reworded opt-outs, and "promise not found" wording; (3) a deterministic owner-command parser in `src/parse.mjs` that asks a clarifying question on ambiguity and derives a key from (kind, order, amount) when none is given.

## What failed
- 3 of 41 eval cases still fail (out of Phase 3 scope, one line each in `EVALS.md`): rf-13 says "unknown order" instead of "not found"; rf-15 has no shop-scope check on owner refunds; rf-19 allows a refund on an unpaid order.
- Choices to know about: when two pending requests compete, the earlier-queued one wins and the later one is refused at approval. The opt-out match is two regexes (a stop/do-not/never word plus a contact word), not a classifier. A keyless repeat of a waiting request is refused as a duplicate, but two different explicit keys with the same amount are not.
- Earlier deviations stand: JSON files, rule-based brain, no file locking, WhatsApp only tested with a fake fetch, `PAYMENTS_MODE=live` throws. Nothing pushed.

## Who did what
- Subagent A (haiku): cookbook verification, `SETUP_LOG.md`.
- Subagent B (haiku): seed data in `shoppilot-app/data/`.
- Subagent C (haiku): `test/payments.test.mjs`, `test/firewall.test.mjs`.
- Subagent D (haiku): `README.md`.
- Subagent F (haiku): `test/execguard.test.mjs`. Subagent G (haiku): `test/parse.test.mjs`, `test/followup.test.mjs`. I read the execguard tests and ran all three files; I did not review the parse and follow-up test code line by line.
- Subagent E (haiku): first draft of the 30 eval cases. You then edited the file: dates, stronger assertions, 11 more cases (41 total). I did not change any case after that.
- Me (Sonnet): everything in `src/`, `evals/run.mjs` and the results, the follow-up refactor (`src/followup.mjs`), the one fix, the demo run log, `EVALS.md`, this file, and review of every subagent result.

## Needed from you next
- Say whether to fix the last 3 failures (rf-13 wording, rf-15 shop scope, rf-19 refund on unpaid order): small rule changes, no keys.
- Future AGI keys for the Future AGI step; a model key if the rule-based brain should become a real model; `WHATSAPP_*` values plus a public HTTPS URL for WhatsApp. None used or stored. I will ask before turning any of it on.
- `vendor/omega/.env` was never read. Nothing pushed, no GitHub repo created.
