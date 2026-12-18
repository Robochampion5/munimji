# ShopPilot security contract (Phase 7.2)

Scope: the local simulator, the CLI, the channel handler and the state files. No business or money rule changes. Anything that would touch the money guard is reported, not fixed.

## Ownership (paths under `shoppilot-app/` unless noted)

| Owner | Files |
|---|---|
| Manager | wiring: `src/store.mjs`, `src/app.mjs` (non-guard parts), `src/cli.mjs`, `src/whatsapp.mjs`, `src/web.mjs`, `src/ui/sim.mjs`, `src/ui/start.mjs`, `src/erase.mjs`, `../scripts/security-check.sh`, README, docs |
| S1 | `src/ui/server.mjs`, `test/ui.*.test.mjs` (token, headers, limits, rate limit) |
| S2 | `public/ui/*`, `../scripts/contrast.mjs` |
| S3 | `src/trace.mjs`, `src/ui/demo-script.mjs`, `test/trace.test.mjs`, `test/script.test.mjs` |
| S4 | `test/security.*.test.mjs`, `../docs/THREAT_MODEL.md`. Read-only on product code. A test for a known, not yet fixed finding uses `{ todo: "F-nn short reason" }` so the suite stays green; the manager removes `todo` when the fix lands. |
| S5 | `src/security/*.mjs`, `test/security.unit.*.test.mjs`. Modules are pure and not wired into the app. |

## Modules (S5). All ES modules, `node:` built-ins only, no dependency.

### `src/security/errors.mjs`
`class SecError extends Error { constructor(status, code, message) }` with `.status` (number), `.code` (string such as `"too_long"`), `.message`. The server maps `SecError` to `{ "error": message, "code": code }`.

### `src/security/limits.mjs`
```
export const LIMITS = { messageChars: 2000, bodyBytes: 16384, jsonDepth: 6, jsonKeys: 64, idChars: 40, ratePerMinute: 30 }
export const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+){1,3}$/          // ord-34, inb-7, cust-r, shop-in, tr-12, ui-crash-3
export function validateId(value, what = "id") -> string          // throws SecError(400,"bad_id") if not a string, over idChars, or not ID_RE
export function validateText(value) -> string                     // returns the text unchanged if valid
export function parseJsonBody(raw: string | Buffer, opts?) -> object   // opts: { maxBytes, maxDepth, maxKeys }
```
`validateText` throws `SecError(400, code)` with codes: `not_text` (not a string), `empty` (zero length after trim), `too_long` (more than `messageChars` Unicode code points), `control_chars` (any of U+0000 to U+0008, U+000B, U+000C, U+000E to U+001F, U+007F to U+009F; `\n` and `\t` are allowed), `bad_unicode` (lone surrogate: `!value.isWellFormed()`), `bidi_override` (U+202A to U+202E, U+2066 to U+2069). It never normalises or rewrites the text.
`parseJsonBody` throws: `body_too_large` 413, `bad_json` 400, `not_object` 400 (top level must be a plain object), `too_deep` 400, `too_many_keys` 400 (total keys over all objects), `forbidden_key` 400 (an own key named `__proto__`, `constructor` or `prototype` at any depth, including inside arrays). An empty body is `{}`. It uses `JSON.parse` and then walks the value; it never uses `eval`, `Function` or a regex over the whole body.

### `src/security/ratelimit.mjs`
```
export function createRateLimiter({ limit = 30, windowMs = 60000, now = Date.now, maxKeys = 10000 }) -> { take(key: string) -> { ok: boolean, remaining: number, retryAfterMs: number }, reset(), size() }
```
Sliding window per key. Memory bounded: when more than `maxKeys` keys exist, expired keys are swept first, then the oldest are dropped. `limit = Infinity` never limits. The clock is injectable so tests do not sleep.

### `src/security/redact.mjs`
```
export function maskPhone(value: string) -> string       // "919800000101" -> "••••0101" (digits kept: the last 4)
export function maskPhones(text: string) -> string        // replaces every phone-like run in free text
export function redactDeep(value, fn = maskPhones) -> value   // returns a deep copy; applies fn to every string value and key-less array item; leaves numbers, booleans, null as they are; depth capped at 20 (deeper values become "[deep]")
```
A phone-like run is a sequence of 8 or more digits, optionally with one leading `+` and single spaces, dashes or dots between digit groups (`+91 98000-00101`). Digits runs shorter than 8 (order ids like `ord-34`, amounts like `1200`, dates like `2026-12-20`) are never touched. The mask is `••••` plus the last four digits. A digit run longer than 15 is treated as one run. `maskPhones` must be linear time (no nested quantifiers) and finish a 100 000 character input in under 50 ms.

### `src/security/atomicfile.mjs`
```
export function ensurePrivateDir(dir) -> void                 // mkdir -p, then chmod 0700 on every directory it created (and on dir itself)
export function writeFileAtomic(path, data: string | Buffer) -> void   // temp file in the same dir (`.<name>.<pid>.<random>.tmp`, mode 0600), fsync, rename over path, chmod 0600; temp file removed on error
export function appendLine(path, line: string) -> void       // one appendFileSync of `line + "\n"` with mode 0600, `O_APPEND`
export function withFileLock(path, fn, { timeoutMs = 5000, staleMs = 10000 } = {}) -> result   // SYNCHRONOUS cross-process lock
```
`withFileLock` takes `<path>.lock` (a directory created with `mkdirSync`, which is atomic), writes the owner pid inside, runs `fn()`, and removes the lock in `finally`. If the lock exists it retries every 5 to 20 ms (sleep with `Atomics.wait` on a `SharedArrayBuffer`, no busy CPU spin) until `timeoutMs`, then throws `SecError(503, "lock_timeout")`. A lock older than `staleMs`, or whose pid is no longer alive (`process.kill(pid, 0)` throws `ESRCH`), is broken. `fn` must be synchronous. Re-entrant calls for the same path in the same process run `fn` directly (a counter), so nested `update` calls cannot deadlock.

## Wiring (manager, wave 2)

- `store.mjs`: `jsonFile.write` uses `writeFileAtomic`, `jsonFile.update` runs read-modify-write inside `withFileLock`, `jsonl.append` uses `appendLine`, directories use `ensurePrivateDir`. State dir and files end up `0700` / `0600`.
- UI server: `parseJsonBody`, `validateId`, `validateText`, token, per-IP limiter (120 state-changing requests a minute), headers. Sim: per-phone limiter (`createSim({ rateLimit })`), `redact` option for the trace store, masked run log, `erase`, `Reset` wipes chats, traces, events and the run-log cache.
- Gateway entry (`gateway.receive` and the WhatsApp webhook path): `validateText` and the per-phone limiter before any parsing.
- `whatsapp.mjs`: body size cap and `Content-Length` check; `web.mjs`: scoped by shop (`createInboxServer(app, { shopId })`; no shop means 400).
- `.state/`, `.env`, `*.log` stay in `.gitignore`.

## Erasure (manager, `src/erase.mjs`: `eraseCustomer(app, customerId, { traces, gateway })`)

Deletes: memory records and blocks (existing `app.memory.erase`), the customer's messages in `outbox.jsonl`, the `source` (proof text) of their promises and of their receipts and inbox payloads, the customer's identity link and pairing records, their name and phone on the customer record (name becomes `Erased customer`, phone `null`), trace events for that customer, simulator chat buffers and event replay. Keeps: orders, order totals, amounts, payment ledger rows, promise amounts and statuses (anonymised financial totals). After erasure: khata, proof, self-service and the brain return "nothing on file" for that customer; a proof file with counts only is written under `<state>/erasure/`.

## Findings format (S4)

`docs/THREAT_MODEL.md` has: assets, actors, trust boundaries, data flow, STRIDE-style table, and a findings table `F-nn | severity (critical/high/medium/low/info) | what | where | status | proposed fix`. A finding that needs a change to the money guard or a money rule is marked `NEEDS DECISION` and never fixed by anyone but the user.

## Limits that stay (documented, not fixed)

The CLI `--shop` flag is a claim, not authentication, and there is no owner login. Anyone with shell access to the machine can read the state directory. The simulator token protects against other web pages, not against other local programs. Backups and exports made earlier are outside erasure.
