# ShopPilot Simulator: UI contract (Phase 7)

A **local chat simulator** for demos and recording. It is not connected to WhatsApp or any network service. Offline, rule-based brain, sandbox money only. Node `node:http` only: no new runtime dependency, no build step, no CDN, no external fonts.

The UI adds **no business logic**. Every action goes through `app`, `gateway`, `firewall`, `payments`, `inbox`, `reconcile`, `khata`, `proof` and `briefing`, the same code the CLI and channel handlers use. The money guard is unchanged.

## Layers and ownership

| Owner | Files (all under `shoppilot-app/`) |
|---|---|
| Manager | `../docs/design/UI_CONTRACT.md`, `src/ui/sim.mjs` (world, identity, clock, chat transcripts, glue), `src/ui/start.mjs`, `package.json` (`"ui"` script), `test/sim.*.test.mjs`, docs |
| S1 | `src/ui/server.mjs`, `test/ui.*.test.mjs` |
| S2 | `public/ui/index.html`, `public/ui/app.js`, `public/ui/styles.css`, `scripts/contrast.mjs` |
| S4 | `test/security.*.test.mjs`, `../docs/THREAT_MODEL.md` (read-only on `src/`) |
| S5 | `src/security/*`, `test/security.unit.*.test.mjs` |
| S6 | nothing (fresh-clone verifier) |
| S3 | `src/trace.mjs`, `src/ui/demo-script.mjs`, hook lines in `src/brain.mjs`, `src/firewall.mjs`, `src/app.mjs` (only `app.trace?.emit(...)` calls), `test/trace.test.mjs`, `test/script.test.mjs` |

Nobody else edits those files. Existing tests must keep passing.

## Identity (server side only)

The page never says who it is. The server keeps a **session**: `{ shopId, customerId }`.
- Owner phone = the `ownerPhone` of the session shop. Customer phone = the `phone` of the session customer. Both are paired on the server at world build time (`gateway.linkOwners()` plus an identity link for every customer). Role and shop are derived by the gateway from the phone, as for a real inbound message.
- `POST /api/session/shop` switches which paired owner the owner phone is bound to (like logging in as another owner). `POST /api/session/customer` switches the chatting customer.
- Request bodies may never carry `role`, `shopId`, `phone` or `customerId` for acting. Extra fields are ignored. Inbox list, approve, reject, khata, briefing, crash use the **session shop only**. Another shop's item answers `404 {"error":"No inbox item inb-N"}` and stays untouched.

## HTTP API

Base: `http://127.0.0.1:<port>` (default `4173`, bound to `127.0.0.1` only). All bodies and replies are JSON (`content-type: application/json; charset=utf-8`). Errors: `{ "error": "<message>" }` with status 400 (bad input), 403 (host/origin/token), 404, 405, 413 (body over 16 KB), 415 (POST without `application/json`), 429 (rate limit, with `retry-after` seconds), 500.

Request checks (every route, including static files and the event stream):
1. `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>` (the port of the socket). Otherwise 403.
2. If an `Origin` header is present it must be `http://127.0.0.1:<port>` or `http://localhost:<port>`. Otherwise 403. (curl sends none: allowed.)
3. No CORS headers, ever. `OPTIONS` answers 405.
4. **(7.2) Token.** Every POST needs header `x-shoppilot-token: <token>`, else 403 `{"error":"missing or wrong token"}`. The token is random per server run (`crypto.randomBytes(32)` hex), compared in constant time, and handed to the page only inside `GET /` as `<meta name="shoppilot-token" content="...">` (the server replaces the placeholder `__TOKEN__` in `index.html`). Never in a URL. GETs and the event stream need no token. `createUiServer(sim, { token })` accepts a fixed token for tests.
4b. POST needs `content-type: application/json`, else 415. Unknown routes 404, wrong method 405.
5. Every response carries `x-content-type-options: nosniff`, `cache-control: no-store`, `referrer-policy: no-referrer`, and static pages carry `content-security-policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. So the page may not use inline scripts, inline `<style>`, or `style="..."` attributes (setting `element.style.x = ...` from JS is fine).

| Method and path | Request body | Response |
|---|---|---|
| `GET /api/health` | none | `{ "ok": true, "mode": "local-simulator", "sandbox": true }` |
| `GET /api/state` | none | `State` (below) |
| `POST /api/reset` | `{}` | `State`. New world, new virtual clock, empty chats and traces. |
| `POST /api/session/shop` | `{ "shopId": "shop-in" }` | `State`. Unknown shop: 400. |
| `POST /api/session/customer` | `{ "customerId": "cust-r" }` | `State`. Unknown customer: 400. |
| `POST /api/clock` | `{ "add": "1h" }` or `{ "add": "1d" }` or `{ "set": "2026-12-20T21:30" }` | `{ "clock": Clock, "released": [Message] }`. `set` is a wall-clock time in the **session shop's timezone** (also accepts a full ISO string with `Z` or an offset). Moving the clock calls `app.releaseHeld()`: held follow-ups whose `sendAfter` has passed are sent and returned as `released` (they also appear in the customer chat). Only the virtual clock moves; the system clock is never touched. |
| (Message, added later) | | An outbound bot reply may carry an optional `friendly` string: a short natural sentence in the language of the message it answers, built in `src/ui/sim.mjs` from the structured outcome and records (no ids). `text` is always the raw reply. The page shows `friendly` in Normal mode and, in Developer mode, while the "Raw replies" switch is off. No `friendly` means the raw text is shown. |
| `GET /api/chat/owner` | none | `{ "messages": [Message] }` for the owner phone of the session shop |
| `GET /api/chat/customer` | none | `{ "messages": [Message] }` for the session customer |
| `POST /api/chat/owner` | `{ "text": "briefing" }` | `{ "messages": [Message], "traceId": "tr-3" }`. `messages` = the new inbound message plus every outbound message this turn produced for that phone. `text` 1 to 2000 characters (`LIMITS.messageChars`), no control characters or malformed Unicode (see SECURITY_CONTRACT), else 400. More than 30 messages a minute from one phone: 429. |
| `POST /api/chat/customer` | `{ "text": "main kal 500 bhej dunga" }` | same shape |
| `GET /api/inbox?status=open` | none | `{ "items": [InboxItem] }`. `status` is `open` (default: pending and held), `all`, or one inbox status. Only the session shop's items. |
| `POST /api/inbox/:id/approve` | `{}` | `{ "item": InboxItem, "messages": [Message], "traceId": "tr-9" }`. Goes through `app.approve(id, { shopId })`. A follow-up in quiet hours comes back `held` with `sendAfter`. |
| `POST /api/inbox/:id/reject` | `{}` | `{ "item": InboxItem, "traceId": "tr-10" }`. Goes through `app.deny(id, { shopId })`. |
| `GET /api/khata` | none | `Khata` (below), session shop only |
| `POST /api/briefing` | `{}` | `{ "message": Message, "traceId": "tr-4" }`. Builds the briefing with `briefingFor(app, shopId)` and delivers it to the owner phone through `app.channel.send`. |
| `POST /api/crash` | `{}` | `CrashResult`. Runs `src/crash-child.mjs` (SIGKILL after the sandbox bank call) on the world's state dir with a fresh key `ui-crash-<n>` on an unpaid order of the session shop, then recovers with `createPayments` retries, exactly as `demo.mjs` step 7. |
| `GET /api/trace` | none | `{ "traces": [Trace] }` newest first, at most 50, session shop and system traces |
| `GET /api/trace/:id` | none | `Trace` or 404 |
| `GET /api/evals` | none | `Evals` (below) |
| `GET /api/runlog` | none | `{ "steps": [{ "name", "ok", "detail" }], "passed": 14, "total": 14, "moneyMoved": false, "computedAt": ISO (real time), "cached": true }`. **(7.1) Returns the last computed result immediately**; the sim computes one in the background at start (`sim.warmRunlog()`) and on first call if none exists. Phone numbers inside `detail` are masked. |
| `POST /api/runlog` | `{}` | Same shape with `"cached": false`. Re-runs `runDemo()` in a throwaway temp dir (a few seconds) and replaces the cache. Autoplay never calls it; only the "Re-run" button does. |
| `POST /api/customer/erase` | `{ "customerId": "cust-r" }` | `{ "erased": true, "customerId", "recordsErased": n }`. Erases that customer (SECURITY_CONTRACT, Erasure). The customer must belong to the session shop, else 404. |
| `GET /api/script` | none | `{ "beats": [Beat], "constants": { "typeMsPerChar": 45, "replyWaitMs": 600 }, "totalMsAt1x": 158000 }` |
| `GET /api/events` | none | Server-sent events (below) |
| `GET /`, `/app.js`, `/styles.css` | none | The three static files from `public/ui/` (allow-list; any other path is 404; no directory traversal) |

### Shapes

```
Clock      { iso, shopLocal: "Sun 20 Dec 2026, 09:30", tz: "Asia/Kolkata", quietHours: boolean }
State      { clock: Clock, session: { shopId, customerId },
             shops: [{ id, name, currency, timezone }],
             customers: [{ id, name, shopId, shopName }],
             about: { simulator: true, brain: "rule-based", model: false, money: "sandbox", whatsapp: false } }
Message    { id: "m-12", dir: "in" | "out", text, at: ISO (virtual), shopTime: "09:30", kind: "user" | "bot" | "delivered" | "briefing", traceId?: "tr-3" }
InboxItem  { id: "inb-4", kind: "followup" | "refund" | "charge" | "payment_record", status: "pending" | "held" | "approved" | "executed" | "refused" | "denied" | "failed",
             summary, reason: string | null, orderId: string | null, customerName: string | null,
             amount: "₹300" | null, amountMinor: number | null, key: string | null,
             sourceText: string | null, draftText: string | null, createdAt, sendAfter: string | null, result: object | null }
Khata      { shopId, currency, total: "₹3000", customers: [{ id, name, openMinor, open: "₹1200", buckets: { "0-7": "₹0", "8-30": "₹1200", "30+": "₹0" }, orders: [{ orderId, open, ageDays, bucket }] }],
             top: [{ id, name, open }] }
CrashResult{ traceId, killedBy: "SIGKILL", steps: [{ label, status }], bankCharges: 1, orderId, key, amount: "₹50" }
Evals      { file, modified: ISO, main: { passed, total, passRate, meanScore, byCategory: { [cat]: { passed, total, score } } },
             heldout: { passed, total, passRate } | null,
             failing: [{ suite: "main" | "heldout", id, input, answer, reasons: [string] }], moneyMoved: boolean }
```
`Evals.file` is the newest file in `evals/results/` by natural file-name order that has `caseResults` (so `phase5_1.json` beats `phase5.json`). A missing or unreadable file answers `{ "error": "..." }` with 404, never a blank panel.

### Event stream

`GET /api/events` answers `text/event-stream`. Every event is one SSE record:
```
event: sim
data: {"seq":12,"type":"chat","slot":"owner"}

```
`type` is one of `chat` (`slot`: `"owner"` or `"customer"`), `inbox`, `clock`, `session`, `reset`, `trace` (`traceId`). `seq` rises by 1 per event. The page reacts by refetching the matching endpoint. A comment line `: ping` is sent every 15 s. No replay: on connect the page fetches everything once. The stream closes cleanly when the server stops.

## Trace order (7.1)

Events are in **causal order**: `intent`, then for each tool call the `tool` event (emitted when the call **starts**, `detail.outcome` filled in when it returns), then the `guard` events that call triggered, then the `record` event, and the reply is `Trace.reply`. A test asserts that for a refund request the sequence is `intent` < `tool request_refund` < `guard request_refund`. `seq` is assigned at emit time, so the order is the seq order.

## Trace (local trace)

Observation only. Called the **local trace**, never "Future AGI tracing". Kept in memory, per world, lost on reset.

```
Trace { id: "tr-7", at: ISO (virtual), slot: "owner" | "customer" | "approval" | "system", actor: "Sharma Store owner" | "Rahul Sharma" | ...,
        shopId, input: string | null, reply: string | null,
        events: [TraceEvent] }
TraceEvent { seq, type: "intent" | "tool" | "guard" | "record" | "note", label: string, detail: object,
             refs: { orderId?, customerId?, promiseId?, inboxId?, receiptKey? } }
```
- `intent`: the rule that matched. `label` e.g. `owner_command:refund` or `parse:payment_received`; `detail` `{ lang, planned }` where `planned` is the tool name, `ask`, `say` or `none`.
- `tool`: a tool call through the firewall. `label` = tool name, `detail` `{ args, outcome }` (outcome at most 200 chars).
- `guard`: a money-guard or approval decision. `label` e.g. `request_refund`, `approve`, `deny`, `deliver`. `detail` `{ decision: "queued" | "refused" | "approved" | "executed" | "failed" | "held" | "denied", reason?: string }`. Reason strings are the guard's own text.
- `record`: a source record read, for example the promise or order a reply was based on (ids in `refs`).
- `note`: free text for system traces (crash demo steps).

`src/trace.mjs` exports `createTraceStore({ now, redact })` returning `{ begin({ slot, actor, shopId, input, customerId }) -> id, emit(type, label, detail, refs), end(id, reply), get(id), list({ limit, shopId }), purgeCustomer(customerId) -> count, clear(), attach(app) }`. `redact` is an optional `(string) -> string` applied to every stored string (input, reply, labels, detail values); default identity. `purgeCustomer` deletes every trace whose `customerId` (from `begin`) or any event `refs.customerId` equals the id. `clear()` drops all traces. `attach(app)` sets `app.trace = { emit }`. `emit` drops events when no trace is open and **never throws**. All hooks are `app.trace?.emit(...)` (or the `trace` handed to `respondFor`), so with no trace attached nothing changes. Nothing in `payments.mjs` or the guard reads the trace. Requests are serialised by the sim, so one trace is open at a time.

## Virtual clock

`createApp({ now: () => clock })` already takes an injectable clock. The sim holds `clock` (a `Date`). Start of a fresh world: `2026-12-20T04:00:00Z` (09:30 IST). Quiet hours (21:00 to 09:00 shop time, shops with an explicit timezone only) are the app's rule; the sim only moves time and calls `app.releaseHeld()`.

## World (fresh after Reset)

`data/seed.json` (shops `shop-1`..`shop-3`, USD, 20 customers) plus **Sharma Store** (`shop-in`, INR, `Asia/Kolkata`, `ownerLang: hinglish`, owner phone `919800000000`) with customers Rahul Sharma `cust-r` (`919800000101`), Priya Iyer `cust-p` (`919800000102`), Amit Gupta `cust-a` (`919800000103`), orders `ord-31` (₹1200, Rahul), `ord-32` (₹800, Priya), `ord-33` (₹400, Amit), `ord-34` (₹600, Rahul, paid), promises `prm-1` (Priya, ₹300 due 2026-12-20) and `prm-2` (Amit, ₹400 due 2026-12-15) exactly as in `src/demo.mjs`. Default session: shop `shop-in`, customer `cust-r`. All owners and customers are paired.

## Beat (autoplay)

`src/ui/demo-script.mjs` exports `BEATS`, `CONSTANTS`, `totalMs(beats = BEATS, speed = 1)`.

```
Beat { id, title, narration,                     // narration: one short line for the presenter
       steps: [Step], tab: "inbox" | "khata" | "trace" | "evals" | "runlog", holdMs }
Step { do: "say", actor: "owner" | "customer", text, expect?: "<regex source>" }   // type the text, send, wait for the reply
     { do: "briefing" } | { do: "crash" }
     { do: "customer", customerId }                // pick a customer in the dropdown
     { do: "approve", kind: "followup" | "payment_record" | "refund" }   // approve the newest pending item of that kind (button click)
     { do: "tab", tab }                            // highlight/open a control-room tab
```
Timing at 1x: for a `say` step, `text.length * 45` ms of typing, then `600` ms wait for the reply; every other step costs `600` ms; after the last step of a beat, `holdMs`. Speeds 0.5x, 1x, 2x divide the time. Total at 1x: at most 165 000 ms (2:45). The run log beat shows the cached result, so it holds for `holdMs` only. Beats, in order: (1) morning briefing in Hinglish, (2) customer Hinglish promise (`main kal 500 bhej dunga`, `haan`) then the owner asks `proof Rahul`, (3) `Amit ko yaad dila do` draft, select customer Amit, approve the follow-up, (4) reconciliation `Priya ne 300 bheje`, approve the record, `Priya ka kitna baaki hai`, (5) refused over-total refund `refund ord-34 5000 demo-big-1` (shows ₹), (6) duplicate key: `refund ord-34 100 dup-key-1` twice, second is refused, (7) crash and resume, (8) eval scores (tab `evals`), (9) run log (tab `runlog`). Deterministic: the same from a fresh Reset, no randomness, no wall-clock reads.

## Phone-shaped chats and accessibility (7.1, S2)

Each chat is a rounded phone frame: status bar (virtual shop time), chat header with contact name, initials avatar and an "online" label, message bubbles with generic delivery ticks (sent, delivered; plain text or CSS shapes, no brand icons), date separators between virtual days, a typing indicator (three dots) shown before a bot reply and removed when it lands, and smooth auto-scroll to the newest message (instant when `prefers-reduced-motion`). Generic styling only: no WhatsApp name, logo, icons or exact colours. Control room: restrained palette, strong hierarchy. Each chat has `role="log"` with `aria-live="polite"` for new messages, labelled controls, a logical tab order, visible `:focus-visible` rings, Esc closes popovers and returns focus to the trigger. Layout has no horizontal overflow at 1280px. `scripts/contrast.mjs` (repo-root `scripts/`, S2) reads the colour tokens from `styles.css`, prints the contrast ratio of every text/background pair and button, and exits non-zero below 4.5:1 (body text) or 3:1 (large text, UI borders).

## Frontend rules (S2)

Vanilla JS, ES modules not required, one `app.js`. All message text is inserted with `textContent` / `createTextNode`. **No `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write` anywhere in `app.js`** (a test greps for them). No inline `style=""`, no inline scripts, no external URLs. Keyboard: Enter sends, Esc closes popovers, visible focus rings, all controls reachable by Tab. Every request failure shows a visible message in the panel it belongs to; empty lists show an empty state. `?present=1` gives body font of at least 18px, hidden phone scrollbars and a cleaner top bar. Layout works from 1280px up. Colours meet WCAG AA. Do not use WhatsApp's name, logo, icons or colours: say "chat simulator". The page shows a SANDBOX badge and an About panel (rule-based brain, no model, sandbox money only, not connected to WhatsApp).

## Sim interface (what `server.mjs` calls; written by the manager in `src/ui/sim.mjs`)

`server.mjs` exports `createUiServer(sim)` (returns an unstarted `http.Server`) and `startUi({ sim, port = 4173 })` (listens on `127.0.0.1`, resolves `{ server, url }`). It does routing, the Host/Origin/content-type checks, body parsing and limits, validation of `text` / ids, static files and SSE. It calls only these `async` methods, which return the response bodies above, and throw `SimError` (has `.status` and `.message`; any other error becomes 500 with a generic message):

```
sim.state()                      sim.reset()
sim.setShop(shopId)              sim.setCustomer(customerId)
sim.setClock({ add } | { set })  -> { clock, released }
sim.chat(slot)                   -> { messages }        // slot "owner" | "customer"
sim.send(slot, text)             -> { messages, traceId }
sim.inbox(status)                -> { items }
sim.decide(id, "approve"|"reject") -> { item, messages?, traceId }
sim.khata()  sim.briefing()  sim.crash()  sim.traces()  sim.trace(id)  sim.evals()  sim.script()
sim.runlog()        -> cached result (computes once if none)     sim.rerunRunlog() -> fresh result    sim.warmRunlog()
sim.erase(customerId) -> { erased, customerId, recordsErased }
createSim({ rateLimit: { limit: 30, windowMs: 60000 } | null })   // per phone; null disables (tests)
sim.subscribe(fn) -> unsubscribe  // fn({ seq, type, ... }) per event
```
Tests for `server.mjs` use a fake `sim` object with these methods, so they do not depend on the manager's file.
