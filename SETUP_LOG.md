# SETUP_LOG: Omega cookbook offline verification

Date (UTC): 2026-12-17
Omega root: `./vendor/omega` (git HEAD `d8e4dbfb8`)
No API keys set. No environment variables were exported by this run.

## Results

Each cookbook was run as `node ./examples/cookbook/<name>/index.mjs` and `node --test ./examples/cookbook/<name>/index.test.mjs` from `./vendor/omega`, with a 120 s timeout each.

| Cookbook | Run | Test | Note |
|---|---|---|---|
| 12-approval-gated-ops-agent | PASS (exit 0) | PASS (8/8) | |
| 13-durable-approval-inbox | PASS (exit 0) | PASS (10/10) | |
| 14-default-deny-tool-firewall | PASS (exit 0) | PASS (11/11) | |
| 24-cross-session-user-profile | PASS (exit 0) | PASS (8/8) | |
| 30-gdpr-erasure | PASS (exit 0) | PASS (14/14) | |
| 38-wait-for-customer-reply | PASS (exit 0) | PASS (6/6) | |
| 41-nightly-scheduled-agent | PASS (exit 0) | PASS (8/8) | Run output ends with a simulated "worker host is down" line; the run still exits 0 and the drain succeeds on the next tick. Scripted behavior, not a failure. |
| 42-payment-saga | PASS (exit 0) | PASS (9/9) | Run output includes a scripted "order 1043 failed at ship-order; plan needs_compensation" line, which is the demo of compensation. |
| 55-regression-and-trajectory-evals | PASS (exit 0) | PASS (11/11) | Run output contains FAIL lines for `eligible-refund` and `late-refund`, and a candidate FAIL. These are the regression gate catching a bad candidate, which is the cookbook's intent. Exit code is 0. |
| 63-slack-and-whatsapp-handlers | PASS (exit 0) | PASS (7/7) | Run output shows a deliberate "whatsapp verify wrong token 403" line from the demo. |
| 65-pairing-gated-bot | PASS (exit 0) | PASS (8/8) | |

Totals: 11/11 cookbooks run cleanly. 11/11 test files pass, 91 individual tests in total, 0 failures.

Logs are in `/private/tmp/claude-501/s/093365556405/scratchpad/cb/` (`<name>.run.log` and `<name>.test.log`).

## Failures

None.

## Environment

| Item | Value | Status |
|---|---|---|
| node | v25.9.0 | OK |
| pnpm | 10.12.1 (matches `packageManager` in Omega `package.json`) | OK |
| git | 2.50.1 (Apple Git-155) | OK |
| gh | 2.92.0 | OK |
| Omega built output | 32 of 33 `packages/*` have `dist/` | OK. `packages/` has 33 entries; one has no `dist/`. Not blocking, since all cookbooks ran. |
| Test runner | `node --test` directly (no package-level script needed) | OK |
| `./vendor/omega/.env` | Exists. Not read or printed. | Note: see below |

Notes:
- `./vendor/omega/.env` exists. This run did not read its values. Make sure it contains no real keys before this repo is shared or committed. The cookbooks ran without any keys set.
- Nothing under `./vendor` was modified. The only file written here is this `SETUP_LOG.md`.
- This is the Step 1 check only. No cookbook failures were found, so nothing has been fixed or worked around.
