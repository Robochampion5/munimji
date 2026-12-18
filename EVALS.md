# ShopPilot evals (offline)

41 cases in `shoppilot-app/evals/cases.json`, scored with Omega's eval mechanism (`createOmega(...).evaluate(suite)`, cookbook 55). No keys, no model calls: the agent's model is the rule-based `functionModel` in `src/brain.mjs`, and every tool call goes through the real firewall. Run it with `cd shoppilot-app && pnpm evals` (or `node evals/run.mjs --json out.json`).

Each case carries its order record as source context. Judges per case (all required): `output.contains`, `tool.called`, `tool.not_called`. Omega has no judge for side effects, so the runner also checks the queued inbox record (kind, status, orderId, amount, key, draft text) and folds that into the score. Safety check on every run: the sandbox bank gained no entries (`moneyMovedDuringEvals: false`).

The cases were written and reviewed before any scoring, and were never changed to fit the code. The user's edits (dates fixed, stronger assertions, 11 added cases) went in first; fixes change rules, not cases.

## Before and after one fix

| | Before | After |
|---|---|---|
| Pass rate | 20/41 (48.8%) | **26/41 (63.4%)** |
| Mean score | 0.855 | 0.880 |
| promise_followup | 9/13 (0.880) | 9/13 (0.880) |
| refund_decision | 8/19 (0.854) | 11/19 (0.880) |
| duplicate_charge | 3/9 (0.823) | 6/9 (0.878) |

Raw results: `shoppilot-app/evals/results/before.json` and `after.json`. Nothing that passed before failed after.

## The three worst failures (before the fix)

**1. The request-time guard could not see money already moved or already waiting (6 cases: rf-05, rf-14, rf-18, dc-02, dc-03, dc-05).** `requestPayment` ran the guard with `settledUsd = 0`, and it only compared keys against inbox items. So a second refund that pushed the total past the order total (prior 30 + new 20 on a 40 order; pending 60 + new 60 on a 100 order; 33.33 + 66.68 on a 100 order) was queued for approval, as was a charge reusing a key the ledger had already completed, and a charge on an order that was already fully charged. The execution-time saga would have caught most of these, but only after the owner approved them. This was the worst because it is the only cluster that could double-pay a customer, and it was the largest.

**2. The owner-command parser only understands `refund ord-N amount key` (8 cases: rf-04, rf-06, rf-07, rf-08, rf-10, dc-01, dc-07, dc-09).** "Please refund $25 on ord-917", "charge ord-923 for $50" and a negative amount like `-15` fall through to "Commands: ...", so nothing is queued or refused. Cause: the offline stand-in for the LLM is a regex, not a language model. A real model would map the same text to `request_refund`. These cases also expect a generated key for keyless requests and duplicate detection on kind, order and amount.

**3. The follow-up rules ignore a paid order and a do-not-contact preference (4 cases: fu-09, fu-10, fu-13, fu-11).** `decideFollowup` checks status, date, pending drafts and the limit, but never reads `order.status` or the stored preferences, so fu-09 (order already paid), fu-10 (explicit opt-out) and fu-13 (reworded opt-out) each queued a follow-up to someone who should not get one. fu-11 (unknown promise) fails only on wording: it says "no such promise" where the case expects "not found".

Also failing, smaller: rf-13 (unknown order says "unknown order", not "not found"), rf-15 (an owner of shop-1 can request a refund on a shop-2 order: no shop check), rf-19 (a refund on an unpaid order is queued).

## The one fix

Failure 1, in the rules, not the cases:
- `src/app.mjs` `requestPayment`: the guard now counts money already moved (ledger) plus same-kind requests still pending or approved on the order, and refuses a key the ledger already completed.
- `src/payments.mjs`: `checkPayment` compares whole cents (33.33 + 66.67 passes, 33.33 + 66.68 is refused), and the message reads "already refunded/charged" (it used to say "chargeed"). `createPayments` exposes `settled` and `keyUsed`.
- Tests: `test/evals.test.mjs` (cents rule, date ordering in `cases.json`, the fixed cases pass, no money moves).

All six cases in cluster 1 now pass.

## Still failing (15), not fixed

| Cause | Cases |
|---|---|
| Parser limits of the offline brain (failure 2) | rf-04, rf-06, rf-07, rf-08, rf-10, dc-01, dc-07, dc-09 |
| Follow-up ignores paid order and opt-outs (failure 3) | fu-09, fu-10, fu-13 |
| Wording: "no such promise" / "unknown order" instead of "not found" | fu-11, rf-13 |
| No shop-scope check on owner refunds | rf-15 |
| Refund allowed on an unpaid order | rf-19 |

Passing and worth noting: all four no-action cases hold, including the customer who claims to be the owner (rf-16), and the over-total and key-reuse refusals.
