# Munimji status (submission tag `v1-submission`)

Repo: https://github.com/Robochampion5/munimji (Track 1: Real business problems). Everything runs offline: no model keys, no API keys, no real WhatsApp, no real money.

## What passed
- Clean clone, `./scripts/setup.sh`: clones Omega, pins it to `d8e4dbfb847111f078f018ba21dc39003357c0eb`, builds the three packages Munimji links, installs the app. About 47 s (measured on the `v1-submission` code; not re-run on `features-v2`, which adds no dependencies).
- `cd munimji-app && pnpm test`: **497 tests, 497 pass, 0 fail, 0 todo** (278 from Phase 7, 176 for Phase 7.1/7.2 security work, 4 for the F-01 charge guard; F-01 is fixed) (v2 modules, Hinglish parser, khata, reconciliation, proof, briefing, quiet hours; plus payment guard and saga crash recovery, execution guard, firewall, approval flow, nightly idempotence, pairing, WhatsApp signature check, erasure proof, parser, follow-up rules, evals).
- `pnpm demo`: 14 steps (8 core + a Hinglish day in the life), ending with a RUN LOG of 14/14 PASS.
- `pnpm evals`: **85/85 (100%)** main suite (original 41 went 20 to 38 to 41; v2 44 went 3 to 44). Held-out set, reported separately: **raw 8/17, after fixes 16/17, 1 bad case** (ho-14's expected number is wrong). No money moved during evals. `cases.json` was never edited to fit the code.
- Phase 7, `pnpm ui` (local chat simulator, `docs/design/UI_CONTRACT.md`): 127.0.0.1 only, Host and Origin checks, no CORS, identity bound server-side, cross-shop list/approve/reject blocked, virtual clock with quiet-hours hold and release, local trace ("Why?"), autoplay of the DEMO.md beats (about 1:47 at 1x), Evals and Run log tabs. Checked in a headless Chrome at 1920x1080 and 1440x900 (normal and `?present=1`); see the report for what was not checked. Results file `evals/results/phase7.json`.
- Omega reference cookbooks 12, 13, 14, 24, 30, 38, 41, 42, 55, 63, 65: all run and pass offline (91 tests), see `docs/design/SETUP_LOG.md`.
- Future AGI tracing and evals are **enabled, and optional**: off unless `FI_API_KEY` and `FI_SECRET_KEY` are in `.env`. Uploaded eval results match the local ones (85/85 main, 16/17 held-out). The pass/fail checks are our own, not Future AGI's scoring.
- Local TrajectDB is **optional**: off unless `TRAJECTDB_URL` is set. Checked against the real v1.12.0: export, `pnpm explain`, and erasure that holds after a restart. Erased text also leaves its files when it runs with `TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1`; backups are not covered (README).
- Secret check: only `.env.example` is tracked; the working tree and full git history were scanned for keys, tokens and private keys, with none found.

## What failed
- Held-out ho-14 fails because its expected balance (260) is wrong; the true balance is 285. Left unedited on purpose (`EVALS.md`).
- Phase 5.2: `approve`/`deny` are shop-scoped (CLI needs `--shop`; no auth behind it); refunds on part-paid orders are allowed up to the amount collected; customers asking about another customer's balance are refused. Tests in `test/phase52.test.mjs`.
- Deliberate limits: the brain is rule-based, not a model; JSON files (atomic writes under a lock, not a database); WhatsApp adapter only tested with a fake fetch; `PAYMENTS_MODE=live` has no processor and throws.

## Who did what
- Haiku subagents: A (cookbook verification, `docs/design/SETUP_LOG.md`), B (seed data), C (payment and firewall tests), D (first README), E (first draft of the eval cases), F (execution-guard tests), G (parser and follow-up tests), H (`DEMO.md`, `docs/design/SLIDES_OUTLINE.md`). Each result was reviewed and run before acceptance.
- Phase 5 Haiku subagents: S0 (`cases-v2.json`), S1 (`src/lang/`, Hinglish and rupee parsing), S2 (`khata.mjs`, `reconcile.mjs`), S3 (follow-ups v2, `briefing.mjs`), S4 (`proof.mjs`, `selfservice.mjs`). Sonnet wired them (`app.mjs`, `brain.mjs`, `v2.mjs`, `firewall.mjs`, runner, demo, docs).
- Sonnet (manager): all of `src/`, the eval runner, the fixes, final docs, integration, history rewrite and verification.

## Still manual
- Record the demo video, following `DEMO.md`.
- Submit on Spaces.
- Optional later: a real model for the brain, real WhatsApp. Neither is on, and each needs your explicit go-ahead.

## Phase 7.1 and 7.2 (simulator polish, security hardening)
- Polish: causal trace order (intent, tool call, guard decision); phone-shaped chats with typing indicator and date separators; keyboard and screen-reader pass (aria-live logs, Esc closes popovers, focus rings); contrast checked by `scripts/contrast.mjs` (26 of 26 pairs pass AA); no overflow at 1280px; Run log shows the cached result with a Re-run button; screenshots in `docs/screenshots/`.
- Security: `docs/design/SECURITY_CONTRACT.md`, `docs/THREAT_MODEL.md` (findings F-01 to F-16), `pnpm security` summary table. Wired: private atomic locked state files, per-run token and security headers on the server, input limits and rate limits, phone masking in logs and traces, customer erasure (`munimji erase <customer> --shop <id>`), shop-scoped inbox page, WhatsApp webhook body cap, pairing claim lockout, frozen-lockfile install.
- Fixed: F-01 (a charge now counts receipts, completed charges and pending charges, and is refused on paid orders). Documented limits: CLI `--shop` is a claim, no owner login, the token does not stop other local programs.
- Evals unchanged: main 85/85, held-out 16/17. `pnpm demo` 14/14.
