# ShopPilot status: v2 features on branch `features-v2` (submission tag `v1-submission`)

Repo: https://github.com/Robochampion5/shoppilot (Track 1: Real business problems). Everything runs offline: no model keys, no API keys, no real WhatsApp, no real money.

## What passed
- Clean clone, `./scripts/setup.sh`: clones Omega, pins it to `d8e4dbfb847111f078f018ba21dc39003357c0eb`, builds the three packages ShopPilot links, installs the app. About 47 s (measured on the `v1-submission` code; not re-run on `features-v2`, which adds no dependencies).
- `cd shoppilot-app && pnpm test`: **190 tests, 0 failures** (v2 modules, Hinglish parser, khata, reconciliation, proof, briefing, quiet hours; plus payment guard and saga crash recovery, execution guard, firewall, approval flow, nightly idempotence, pairing, WhatsApp signature check, erasure proof, parser, follow-up rules, evals).
- `pnpm demo`: 14 steps (8 core + a Hinglish day in the life), ending with a RUN LOG of 14/14 PASS.
- `pnpm evals`: **82/85 (96.5%)**, mean 0.995 (original 41: 38; v2 44: 44; v2 was 3/44 before the code). Original baseline 20/41. No money moved during evals. `cases.json` was never edited to fit the code.
- Omega reference cookbooks 12, 13, 14, 24, 30, 38, 41, 42, 55, 63, 65: all run and pass offline (91 tests), see `SETUP_LOG.md`.
- Secret check: only `.env.example` is tracked; the working tree and full git history were scanned for keys, tokens and private keys, with none found.

## What failed
- 3 of 85 eval cases still fail (reasons in `EVALS.md` and the README): rf-13 says "unknown order" instead of "not found"; rf-15 has no shop-scope check on owner refunds; rf-19 allows a refund on an unpaid order.
- Deliberate limits: the brain is rule-based, not a model; JSON files with no file locking; WhatsApp adapter only tested with a fake fetch; `PAYMENTS_MODE=live` has no processor and throws.
- Future AGI tracing and evals are **not enabled** because platform keys are not available yet.

## Who did what
- Haiku subagents: A (cookbook verification, `SETUP_LOG.md`), B (seed data), C (payment and firewall tests), D (first README), E (first draft of the eval cases), F (execution-guard tests), G (parser and follow-up tests), H (`DEMO.md`, `SLIDES_OUTLINE.md`). Each result was reviewed and run before acceptance.
- Phase 5 Haiku subagents: S0 (`cases-v2.json`), S1 (`src/lang/`, Hinglish and rupee parsing), S2 (`khata.mjs`, `reconcile.mjs`), S3 (follow-ups v2, `briefing.mjs`), S4 (`proof.mjs`, `selfservice.mjs`). Sonnet wired them (`app.mjs`, `brain.mjs`, `v2.mjs`, `firewall.mjs`, runner, demo, docs).
- Sonnet (manager): all of `src/`, the eval runner, the fixes, final docs, integration, history rewrite and verification.

## Still manual
- Record the demo video, following `DEMO.md`.
- Submit on Spaces.
- Optional later: Future AGI tracing and evals once keys exist, a real model for the brain, real WhatsApp. None are on, and each needs your explicit go-ahead.
