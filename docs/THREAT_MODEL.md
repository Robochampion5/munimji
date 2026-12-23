# Munimji threat model (S4, waves 1 and 2)

Scope: the local simulator (`munimji-app/src/ui/*`), the CLI, the WhatsApp channel handler, the gateway pairing, and the state directory. Read-only review of product code; findings are tested in `munimji-app/test/security.*.test.mjs`. A test for a known, unfixed finding uses `{ todo: "F-nn ..." }`.

## Assets

- Money state: sandbox ledger (`payments/ledger.jsonl`, `bank.jsonl`), receipts, order totals.
- Approval inbox (`inbox.json`): the only path to money and messages.
- Customer personal data: names, phones, promise source text, chat transcripts (`outbox.jsonl`), memory.
- Pairing records and identity links (`gateway/`).
- Secrets: WhatsApp access token, app secret, verify token (env only).

## Actors

- Shop owner (paired owner phone). Acts for one shop only.
- Customer (paired customer phone). Own orders and promises only.
- Unpaired stranger on WhatsApp: gets a pairing code, nothing else.
- Other local web page (browser, DNS rebinding, CSRF).
- Other local program or user on the same machine (can read state dir).
- Meta/WhatsApp webhook sender (untrusted until HMAC verifies).

## Trust boundaries

1. Browser to `127.0.0.1` simulator HTTP (Host/Origin checks, content-type, body cap).
2. WhatsApp webhook to `createWhatsApp` server (HMAC over raw body, verify token on GET).
3. Chat text to the brain (untrusted text; only tools can act, through the firewall).
4. Brain/tools to the inbox (queue only) and inbox to payments (guarded by `checkPayment` and `checkReceipt`).
5. Process to state files on disk (no locking, default modes).

## Data flow (short)

Chat text -> gateway (pairing gate: role from phone) -> `think` -> `plan` (rules) -> firewall (role per tool) -> tool queues `inbox` item -> owner decides (`approve`/`deny`, shop scoped) -> `payments` saga -> sandbox bank + ledger + receipts. Money moves only in `approve`.

## STRIDE

| Category | Where | Assessment |
|---|---|---|
| Spoofing | Owner/customer identity | Phone to account via identity store. Not authenticated beyond the phone; CLI `--shop` is a claim (documented limit). |
| Spoofing | WhatsApp webhook | HMAC-SHA256 over raw bytes, constant-time. Covered by tests. |
| Tampering | Inbox and ledger | Writes are plain read-modify-write with no lock (F-05). |
| Repudiation | Trace | Local trace is observation only. Not tamper-evident. |
| Information disclosure | Customer replies | No cross-customer names or other-shop orders found by fuzz (10,400 messages). The help text quotes an example id `ord-5` (seed order of another shop) (F-12, info). |
| Information disclosure | State files | Default modes, no 0600/0700 (F-05). |
| Information disclosure | Erasure | `eraseCustomer` plus `POST /api/customer/erase` (F-02 fixed). Owner-turn traces that mention the name or phone are purged too (F-15 fixed). |
| Information disclosure | Future AGI tracing (opt-in) | Off without both keys. Exports the phone-masked trace over HTTPS; names and message text leave the machine unless `OMEGA_FI_CAPTURE_CONTENT=false`. Erasure cannot reach traces already sent. |
| Information disclosure | TrajectDB (opt-in) | Off without `TRAJECTDB_URL`; loopback only, no redirects. Same masked traces. Omega's own unmasked exporter to that URL is disabled. Only validated ids go into SQL. Erasure deletes and re-checks, or fails loudly. TrajectDB itself has no login in this setup, and erased text leaves its files only with `TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1`; backups keep it. |
| Denial of service | WhatsApp body | No size cap, the client sees a reset on 5 MB (F-04). |
| Denial of service | Parser | Quadratic punctuation strip on a 20k-char token, about 150 ms (F-08). |
| Denial of service | Simulator | No per-phone limiter in `createSim` (F-11). |
| Elevation of privilege | Charge over collection | `checkPayment` once ignored receipts for charges, so collected could exceed the order total (F-01, fixed). |
| Elevation of privilege | Simulator POST | Per-run token (F-07, fixed in wave 2). Browser CSRF is blocked by the token, the Origin check and no CORS. Local programs can still read the page. |

## Findings

| ID | Severity | What | Where | Status | Proposed fix |
|---|---|---|---|---|---|
| F-01 | high | A charge can take an order past its total after a received payment (500 receipt + 800 charge on an 800 order both execute). A charge on a paid order is also allowed. | `src/payments.mjs` `checkPayment` (charge branch), `src/app.mjs` `requestPayment` | FIXED. Tests: `payments.charge-guard`, `security.invariants`. | Applied: receipts and completed charges count as collected, paid or delivered orders are refused, pending charges are subtracted. |
| F-02 | high | Erasure is incomplete: `memory.erase` removes memory only. Erasure through `eraseCustomer` covers outbox, promise source, receipts, inbox scrub, and identity. The sim has `erase`, but there is no `POST /api/customer/erase` route in `server.mjs`. | `src/ui/server.mjs` ROUTES, `src/erase.mjs` | fixed (wave 2): `POST /api/customer/erase` wired; erasure tested end to end in `security.erase` | None. |
| F-03 | medium | Inbox page listed all shops' pending items. Now scoped by `shopId`. Host header not checked (DNS rebinding could read it). | `src/web.mjs` | fixed (wave 2): scoped by shop and Host-checked; tested in `security.headers` | None. |
| F-04 | medium | WhatsApp webhook reads the whole body with no size cap and no Content-Length check. A 5 MB POST gets a reset, no 413. | `src/whatsapp.mjs` | fixed (wave 2): 413 for a 5 MB POST. The older `security.channel` assertion still expects 401 or reset, so that file fails until it accepts 413 | None. |
| F-05 | medium | `jsonFile` has no lock (read-modify-write races across processes), a fixed `${path}.tmp` name, and default modes (state files and dirs not 0600/0700). `security/atomicfile.mjs` exists but is not wired. | `src/store.mjs` | fixed (wave 2): atomic writes, cross-process lock, 0700/0600; tested in `security.storage` | None. |
| F-06 | medium | Pairing claim has no attempt counter or lockout. Codes are 6 characters from 32 symbols, single-use and 15-minute TTL (store-level expiry is correct). Gate uses the real clock, not the app clock. | `@omega/gateway` pairing, `src/gateway.mjs` | fixed (wave 2, manager): failed-claim counter in `approvePairing`. Not re-tested in wave 2 | None. |
| F-07 | medium | Simulator POST routes have no `x-munimji-token` check yet. | `src/ui/server.mjs` | fixed (wave 2): per-run token, constant-time compare, meta in `GET /` only; tested in `security.input` and `security.headers` | None. |
| F-08 | low | `parseOwnerCommand` strips edge punctuation with a quadratic regex. A 20k-char token takes about 150 ms. The 2000-char contract cap keeps it under 10 ms. | `src/parse.mjs` | fixed (wave 2, manager): edge strip is linear. Not re-tested in wave 2 | None. |
| F-09 | low | `parseAmount` turns a 400-digit number into `minor: Infinity`. Downstream guards refuse it (not a finite positive), but the parser should say so. | `src/lang/amount.mjs` | fixed (wave 2, manager): non-finite amounts refused. Not re-tested in wave 2 | None. |
| F-10 | low | Simulator text limit is 500 characters (contract: 1 to 2000) and there are no control, bidi or lone-surrogate checks at the sim/server layer. `security/limits.mjs` has `validateText`, not wired. | `src/ui/server.mjs` `textOf` | fixed (wave 2): `validateText` wired, 2000 limit; tested in `security.input` | None. |
| F-11 | low | `createSim` ignores `rateLimit`, so there is no per-phone limit on chat. | `src/ui/sim.mjs` | fixed (wave 2): per-phone limiter wired; tested in `security.input` | None. |
| F-12 | info | The brain's help text quotes example ids (`ord-5`, `ord-12`), which are seed ids of other shops. Harmless, misleading. | `src/brain.mjs` | noted | Use a made-up example id. |
| F-13 | info | `eval`, `new Function`, `vm`: none in `src/`. `spawnSync` is used with a fixed argv and no shell (crash demo, `demo.mjs`, `sim.mjs`); `w.dir` and JSON args are not shell-interpreted. | `src/ui/sim.mjs`, `src/demo.mjs` | no issue | None. |
| F-14 | info | Customer chat: no cross-customer name or other-shop order id in 5,133 customer messages (fuzz), pass. Owner queues only: no ledger or receipt change from owner messages (fuzz), pass. | tests | verified | None. |
| F-15 | medium | After erasure, the owner's own turns keep the customer's name: trace `input` ("proof Rahul") and `reply` text are not purged, because `purgeCustomer` matches only customer id refs. | `src/trace.mjs` `purgeCustomer`, `src/ui/sim.mjs` `turn` | fixed (manager): `purgeCustomer` also matches the name and phone. Test passes | Also drop or mask traces whose text holds the erased name or phone, or store the owner's input redacted by name. |
| F-16 | info | Self-service after erasure answers "Your balance is ₹1000." for the erased id. No name or phone is shown, and the contract says "nothing on file", so the behaviour and the contract differ. Orders and ledger rows are kept by design, and they still point at `cust-r`. | `src/selfservice.mjs`, `src/erase.mjs` | fixed (manager): the self-service and brain lookups treat an erased customer as not on file (`src/v2.mjs`) | Done. |

## Limits that stay (documented in docs/design/SECURITY_CONTRACT.md)

The CLI `--shop` flag is a claim, not authentication. No owner login. Anyone with shell access can read the state directory. The simulator token (once in place) protects against web pages, not local programs. Backups made before erasure are outside it.
