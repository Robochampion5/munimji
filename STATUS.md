# ShopPilot status: ready for submission

Repo: https://github.com/Robochampion5/shoppilot (Track 1: Real business problems). Everything runs offline: no model keys, no API keys, no real WhatsApp, no real money.

## What passed
- Clean clone, `./scripts/setup.sh`: clones Omega, pins it to `d8e4dbfb847111f078f018ba21dc39003357c0eb`, builds the three packages ShopPilot links, installs the app. About 47 s.
- `cd shoppilot-app && pnpm test`: **52 tests, 0 failures** (payment guard and saga crash recovery, execution guard, firewall, approval flow, nightly idempotence, pairing, WhatsApp signature check, erasure proof, parser, follow-up rules, evals).
- `pnpm demo`: 8 steps, ending with a RUN LOG of 8/8 PASS.
- `pnpm evals`: **38/41 (92.7%)**, mean 0.990. Baseline 20/41, after fix 1 26/41, after fix 2 38/41. No money moved during evals. `cases.json` was never edited to fit the code.
- Omega reference cookbooks 12, 13, 14, 24, 30, 38, 41, 42, 55, 63, 65: all run and pass offline (91 tests), see `SETUP_LOG.md`.
- Secret check: only `.env.example` is tracked; the working tree and full git history were scanned for keys, tokens and private keys, with none found.

## What failed
- 3 of 41 eval cases still fail (reasons in `EVALS.md` and the README): rf-13 says "unknown order" instead of "not found"; rf-15 has no shop-scope check on owner refunds; rf-19 allows a refund on an unpaid order.
- Deliberate limits: the brain is rule-based, not a model; JSON files with no file locking; WhatsApp adapter only tested with a fake fetch; `PAYMENTS_MODE=live` has no processor and throws.
- Future AGI tracing and evals are **not enabled** because platform keys are not available yet.

## Who did what
- Haiku subagents: A (cookbook verification, `SETUP_LOG.md`), B (seed data), C (payment and firewall tests), D (first README), E (first draft of the eval cases), F (execution-guard tests), G (parser and follow-up tests), H (`DEMO.md`, `SLIDES_OUTLINE.md`). Each result was reviewed and run before acceptance.
- Sonnet (manager): all of `src/`, the eval runner, the fixes, final docs, integration, history rewrite and verification.

## Still manual
- Record the demo video, following `DEMO.md`.
- Submit on Spaces.
- Optional later: Future AGI tracing and evals once keys exist, a real model for the brain, real WhatsApp. None are on, and each needs your explicit go-ahead.
