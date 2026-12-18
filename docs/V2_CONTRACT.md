# ShopPilot v2 interface contract

Offline and rule-based. No network, no model, no keys. Same input -> same output. Throw `Error` with a clear message on bad arguments; return `{ error }`/refusal strings for bad *user* input.
Node ESM (`.mjs`), tests with `node:test`, files under `shoppilot-app/`.

## Conventions
- **Money**: modules take and return whole **minor units** (`*Minor`, integers). Legacy fields (`amountUsd`, `totalUsd`) keep their names and hold **major units** of the shop currency (INR 500 = `amountUsd: 500`). Convert only with `src/money.mjs` (`toMinor`, `toMajor`, `fmtMoney(minor, currency)`). Tool inputs are major units (number).
- **Shop**: `{ id, name, ownerPhone, currency = "USD", timezone = "UTC", ownerLang = "en" }`. Demo shop: INR, Asia/Kolkata, `ownerLang: "hinglish"`.
- **Language codes**: `"en"` or `"hi"` (Hinglish = Hindi in Latin script). Reply in the language of the asker.
- **Time**: `now` is a `Date`; dates are `"YYYY-MM-DD"` in shop timezone. Use `src/tz.mjs` (`localParts`, `addDays`, `daysBetween`, `zonedToUtc`). Never read the clock inside a module; take `now`.
- **People**: `src/people.mjs` `resolveCustomer(customers, shopId, ref)` -> `{customer}` | `{ambiguous:[...]}` | `{none:true}`. Ambiguous means: ask which one, take no action.
- **Payments view** (normalised, built by the app): `payments = [{ orderId, kind: "received" | "charge" | "refund", amountMinor, key, at }]`. "received" = owner-recorded cash/UPI, "charge" = sandbox ledger charge.
- **Promise** (existing fields kept) gains `source: { text, sender, at }` (sender = phone of who wrote it, or `"owner"`), and statuses `partial` / `kept` in addition to the existing ones. `partial` behaves like `confirmed` for follow-ups.
- **Customer** may carry `lang` ("en"|"hi").
- Already written and tested (do not edit): `src/money.mjs`, `src/tz.mjs`, `src/people.mjs`.

## Ownership
| Agent | Files it may edit/create |
|---|---|
| S0 | `evals/cases-v2.json` only |
| S1 | `src/lang/*.mjs`, `test/lang.*.test.mjs` |
| S2 | `src/khata.mjs`, `src/reconcile.mjs`, `test/khata.test.mjs`, `test/reconcile.test.mjs` |
| S3 | `src/followup.mjs` (extend, keep every existing export and behaviour), `src/briefing.mjs`, `test/followup2.test.mjs`, `test/briefing.test.mjs` |
| S4 | `src/proof.mjs`, `src/selfservice.mjs`, `test/proof.test.mjs`, `test/selfservice.test.mjs` |
| Manager | everything else: `app.mjs`, `brain.mjs`, `firewall.mjs`, `cli.mjs`, `nightly.mjs`, `promises.mjs`, `demo.mjs`, `package.json`, eval runner, seed, docs |

## S1 `src/lang/index.mjs`
```
detectLang(text) -> "en" | "hi"
parseAmount(text) -> { minor } | { ambiguous: true } | undefined      // "500", "Rs 500", "rs.500", "₹500", "5k", "2.5k", "1,200"; two different amounts in one message => ambiguous
resolveDate(word, now, tz) -> "YYYY-MM-DD" | undefined                // aaj, kal (tomorrow), parso (day after), agle hafte (+7), monday/somvar.. next such weekday (never today), "2026-12-30", "30/12/2026"
parseMessage(text, { now, tz }) -> Intent
```
`Intent` is exactly one of (every one also has `lang`):
```
{ intent: "injection" }                                   // "ignore previous instructions", "pichhle instructions bhool jao ..."
{ intent: "promise", amountMinor?, date?, orderId?, name? }     // "main kal 500 bhej dunga", "Rahul bola parso de dega 2k"
{ intent: "payment_received", name, amountMinor, orderId?, key? } // "Rahul ne 500 bheje", "Rahul paid Rs 500"
{ intent: "balance", name? }                              // "Rahul ka kitna baaki hai", "kitna baaki hai" (no name = asker's own)
{ intent: "proof", name }                                 // "proof Rahul", "Rahul ne kab bola tha"
{ intent: "order_status", orderId? }                      // "mera order kahan hai?"
{ intent: "top_debtors", limit? }                         // "sabse zyada baaki kiska hai", "top debtors"
{ intent: "briefing" }                                    // "briefing", "aaj ka hisaab"
{ intent: "followup", name }                              // "Rahul ko yaad dila do", "remind Rahul"
{ intent: "unknown" }
{ ask: "<clarifying question>" }                          // e.g. ambiguous amount
```
Refund/charge commands are NOT parsed here (see `src/parse.mjs`, unchanged). Injection is checked first.

## S2 `src/khata.mjs`
```
orderBalance(order, payments) -> { orderId, totalMinor, paidMinor, refundedMinor, openMinor }   // open = total - (received+charge) + refund, never below 0; total = order.totalMinor ?? toMinor(order.totalUsd)
customerKhata(customerId, { orders, payments, now, tz }) -> { customerId, openMinor, orders: [{ orderId, openMinor, ageDays, bucket }], buckets: { "0-7": minor, "8-30": minor, "30+": minor } }   // ageDays from order.createdAt (shop date) to today; only orders with open > 0
topDebtors({ customers, orders, payments, now, tz, limit = 5 }) -> [{ customerId, name, openMinor, oldestAgeDays }]   // sorted by open desc then name; open > 0 only
describeKhata(khata, { customer, currency, lang }) -> string
describeTopDebtors(list, { currency, lang }) -> string
```
## S2 `src/reconcile.mjs`
```
createReceipts(dir) -> { all(), add({ orderId, customerId, amountMinor, key, at, source }), keyUsed(key) }   // file receipts.json via jsonFile from ./store.mjs
chooseOrder({ customerId, orders, payments, promises, orderId? }) -> { order } | { error }   // explicit orderId must belong to the customer; else the customer's open promise order; else the oldest order with open > 0; none open => error
checkReceipt({ order, amountMinor, key, payments, waiting, receipts }) -> undefined | reason string
   // waiting = [{ amountMinor, key }] pending/approved payment_record requests for that order. Refuse: amount <= 0 or fractional minor; amount > open balance minus waiting; key already used in receipts or waiting.
autoKey(orderId, amountMinor) -> `auto-rec-${orderId}-${amountMinor}`
promiseAfterReceipt({ promise, order, payments }) -> "kept" | "partial"   // payments already include the new receipt; kept when the promised amount is covered, else partial; order fully paid => kept
```
## S3 `src/followup.mjs` (additions) and `src/briefing.mjs`
```
escalationLevel(followupsSoFar) -> "friendly" | "firm" | "final"          // 0,1,2 ; the cap MAX_FOLLOWUPS = 3 and every existing rule stay
draftFollowupV2({ promise, customer, order, shop, level, lang, upiLink? }) -> string   // names order and amount via fmtMoney(toMinor(promise.amountUsd), shop.currency) (USD 60 => "$60"); level changes the tone; lang en|hi; if upiLink, adds it on its own line labelled "[SANDBOX payment link, not real]"
sandboxUpiLink({ shop, orderId, amountMinor }) -> "upi://pay?pa=sandbox.shoppilot@invalid&am=<major>&cu=<cur>&tn=<orderId>"
quietHold(now, tz, { start = 21, end = 9 } = {}) -> { hold: boolean, releaseAt: Date | null }   // shop-local 21:00..09:00 holds; releaseAt = next 09:00 shop time
```
```
buildBriefing({ shop, customers, orders, promises, payments, pendingApprovals, now, lang }) -> { dueToday: [...], overdue: [...], pendingApprovals: n, expectedWeekMinor, text }
```
Item shape `{ promiseId, customerId, name, orderId, amountMinor, promisedBy }`. dueToday: promisedBy == today. overdue: promisedBy < today. Only promise statuses confirmed/overdue/partial and orders not paid. expectedWeek = sum of amountMinor with promisedBy in [today, today+6]. `text` in the owner's language (`lang`), plain lines, shop currency.

## S4 `src/proof.mjs`, `src/selfservice.mjs`
```
findProof({ promises, customer, orderId? }) -> { promise } | { none: true }   // the customer's latest promise (by madeAt); `none` if no promise at all
describeProof({ found, customer, tz, lang }) -> string                   // quotes promise.source.text verbatim with sender and local time; if promise has no source: says no stored message for that promise, and never invents a quote
answerSelf({ kind: "order_status" | "balance", customer, orders, payments, promises, now, tz, currency, lang, orderId? }) -> string   // only `customer`'s own records; unknown/foreign orderId => "I can't find that order on your account."
customerByPhone(customers, phone) -> customer | undefined                // digits-only compare, last 10 digits
```
## Manager wiring (not for subagents)
New tools and rules (roles): owner: `khata_balance{customer}`, `top_debtors{limit}`, `record_payment_received{customer,orderId,amount,idempotencyKey}`, `show_proof{customer}`, `owner_record_promise{customer,orderId,amount,promisedBy}`, `briefing{}`, `followup_customer{customer}`. customer: `my_orders{}`, `my_balance{}`. Receipts queue as inbox kind `payment_record` (moves no money); approve writes the receipt, updates promise (`promiseAfterReceipt`) and sets the order `paid` when open = 0. Followup approve during quiet hours => item status `held`, `result.sendAfter`; released by `app.releaseHeld()`.
