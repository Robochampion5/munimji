# ShopPilot demo script (about 1:47 at 1x)

Everything runs offline in a local chat simulator: no model, no keys, no WhatsApp, no network. Money moves only in the sandbox ledger.

## Before you record

- [ ] From the repo root run `./scripts/setup.sh` once, then `cd shoppilot-app && pnpm ui`.
- [ ] Open `http://127.0.0.1:4173/?present=1` (Normal mode, recording: larger type, hidden phone scrollbars) in a 1920x1080 window. Record in Normal mode: the owner chat, the customer chat and the Activity log are all you need.
- [ ] Press **Reset** (speed is 1x by default), do one dry run of **Play demo**, then Reset again.
- [ ] No keys or `.env` needed. The simulator writes only to a temp folder.

## Script (Play demo follows these beats; the times are at 1x)

| Time | Beat (tab shown) | What you see | Say |
|---|---|---|---|
| 0:00 to 0:11 | Morning briefing (Inbox) | Hinglish briefing in the owner chat: `Aaj due: 1 (total ₹300)`, overdue ₹400 | "Small shops chase late payments over chat. Every morning the owner gets a briefing in their own language." |
| 0:11 to 0:29 | Promise in Hinglish (Trace) | Rahul types `main kal 500 bhej dunga`, then `haan`; the owner asks `proof Rahul` and gets the quoted message | "Dates and amounts are worked out in code. Proof quotes his exact words." |
| 0:29 to 0:43 | Follow-up draft (Inbox) | `Amit ko yaad dila do` makes a draft with a `[SANDBOX payment link, not real]`; Approve; it lands in Amit's chat marked delivered | "A reminder is only a draft until the owner approves it." |
| 0:43 to 0:58 | Payment record (Khata) | `Priya ne 300 bheje` is queued; Approve; `Priya ka kitna baaki hai` | "A payment record moves no money. It marks the promise kept." |
| 0:58 to 1:07 | Over-total refund (Inbox) | `Refused: refund of ₹5000 exceeds the order total of ₹600` | "Refused before anything is queued, in the shop's own currency." |
| 1:07 to 1:20 | Duplicate key (Inbox) | `refund ord-34 100 dup-key-1` twice; the second says `Refused: duplicate of inb-N` | "The same key twice is refused. No double refund." |
| 1:20 to 1:31 | Crash and resume (Trace) | Card: killed by SIGKILL, `in_flight`, `resumed`, `duplicate_blocked`, `sandbox bank charges: 1` | "The process is killed mid-payment. After the retry the bank holds exactly one charge." |
| 1:31 to 1:42 | Eval scores (Evals) | `85/85` main, `16/17` held-out, the one failing case | "85 offline cases pass, and 16 of 17 unseen messages. One held-out case has a wrong expected number; we left it." |
| 1:42 to 1:47 | Run log (Run log) | 14 PASS rows, `money moved: no`, "Last computed" time | "Fourteen checks, computed once and shown at once. No real money moved. The brain is a rule-based stand-in." |

In Normal mode (about 1:31 at 1x, 1:01 at 1.5x, 0:45 at 2x) the "Tab shown" in brackets is not on screen: approve with the buttons on the owner's chat message, read Khata answers in the chat, and the crash result as money lines in the Activity log. The Eval scores and Run log beats only open Developer-mode tabs, so Play demo skips them; stop the recording after the crash beat, or say the last two lines over the Activity log. For the full run with every tab (1:47 at 1x, 1:11 at 1.5x, 0:53 at 2x), open `?dev=1&present=1`.

Controls while recording: Pause and Resume (the one button in the top bar). The top bar also has a 1x, 1.5x and 2x speed selector. Step, Stop and the 0.5x to 2x speed buttons are in Developer mode; both selectors set the same speed. The Run log beat shows the last computed result at once (the server computes it when it starts); the Re-run button recomputes it in a few seconds, and autoplay never presses it.

## Extra moments you can do by hand (not in the autoplay)

- **Quiet hours:** ask `Amit ko yaad dila do`, press **Set time** and enter 21:30, then Approve: the item shows `held`. Set the time to the next morning 09:05: the message is delivered to Amit.
- **Switch shop:** pick another shop in the top bar; the owner phone becomes that shop's owner and sees only that shop's items.
- **Why?** on any bot reply opens its local trace.

## Notes for the narrator

- Keep the words short. Do not say "AI-powered". Say "rule-based stand-in" for the brain; it is not a model.
- Say "chat simulator", not a messaging brand. It is not connected to any messaging service.
- If a beat fails on camera, stop and rerun from Reset. Do not edit the output. A reply that differs from what was expected shows an amber note in the playback bar.
- The timings come from the script's own constants (typing 45 ms per character, 600 ms per reply wait, plus a hold per beat). They have not been measured against a recorded video.

## Terminal fallback

`pnpm demo` prints the same 14 checks as text (a RUN LOG at the end), `pnpm evals` prints the scores, `pnpm briefing` prints the briefings. The older terminal walk-through is in git history at the `v1-submission` tag.
