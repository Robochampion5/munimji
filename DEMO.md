# Munimji demo script (about 1:47 at 1x)

Everything runs offline in a local chat simulator: no model, no keys, no WhatsApp, no network. Money moves only in the sandbox ledger.

## Before you record

- [ ] From the repo root run `./scripts/setup.sh` once, then `cd munimji-app && pnpm ui`.
- [ ] Open `http://127.0.0.1:4173/?present=1` (Normal mode, recording: larger type, hidden phone scrollbars) in a 1920x1080 window. Record in Normal mode: the owner chat, the customer chat and the Activity log are all you need.
- [ ] Press **Reset** (speed is 1x by default), do one dry run of **Play demo**, then Reset again.
- [ ] No keys or `.env` needed. The simulator writes only to a temp folder.

## Script (Play demo follows these beats; the times are at 1x)

| Time | Beat (tab shown) | What you see | Say |
|---|---|---|---|
| 0:00 to 0:11 | Morning briefing (Inbox) | Hinglish briefing in the owner chat: in Normal mode a short Hinglish summary ("Namaste! Aaj aane hain: Priya ₹300. Overdue: Amit ₹400. ..."); the raw briefing (`Aaj due: 1 (total ₹300)`) is in the Activity log and in Developer mode | "Small shops chase late payments over chat. Every morning the owner gets a briefing in their own language." |
| 0:11 to 0:29 | Promise in Hinglish (Trace) | Rahul types `bhaiya kal tak 500 bhej dunga`, then `haan`; the owner asks `Rahul ne kya bola tha?` and gets: "Rahul ne 20 Dec ko kaha tha: “bhaiya kal tak 500 bhej dunga”. Rakam ₹500, 21 Dec tak." | "Dates and amounts are worked out in code. Proof quotes his exact words." |
| 0:29 to 0:43 | Follow-up draft (Inbox) | `Amit ko yaad dila do` gets "Amit ke liye ₹400 ka reminder likh diya hai (15 Dec tak). Aap approve karenge tabhi jaayega."; Approve; the draft (with a `[SANDBOX payment link, not real]`) lands in Amit's chat marked delivered | "A reminder is only a draft until the owner approves it." |
| 0:43 to 0:58 | Payment record (Khata) | `Priya ne 300 bheje` gets "Samajh gaya, Priya ne ₹300 diye. Aapki manzoori ke liye rakh liya hai, paisa kahin nahi jaata."; Approve; then `Priya ka kitna baaki hai?` answers "Priya ka ₹500 baaki hai. Sabse purana bill 12 din purana hai." | "A payment record moves no money. It marks the promise kept." |
| 0:58 to 1:07 | Over-total refund (Inbox) | `ord-34 ka 5000 wapas kar do` gets "Maine yeh queue nahi kiya: ₹5000, Rahul ke order total ₹600 se zyada hai." (raw: `Refused: refund of ₹5000 exceeds the order total of ₹600`) | "Refused before anything is queued, in the shop's own currency." |
| 1:07 to 1:21 | Duplicate key (Inbox) | `ord-34 ka 100 wapas kar do` twice (no key typed); the second gets "Yeh refund request pehle se hai, isliye dobara nahi joda." (raw: `Refused: duplicate of inb-N`) | "The same request twice is refused. No double refund." |
| 1:21 to 1:31 | Crash and resume (Trace) | Card: killed by SIGKILL, `in_flight`, `resumed`, `duplicate_blocked`, `sandbox bank charges: 1` | "The process is killed mid-payment. After the retry the bank holds exactly one charge." |
| 1:31 to 1:43 | Eval scores (Evals) | `85/85` main, `16/17` held-out, the one failing case | "85 offline cases pass, and 16 of 17 unseen messages. One held-out case has a wrong expected number; we left it." |
| 1:43 to 1:47 | Run log (Run log) | 14 PASS rows, `money moved: no`, "Last computed" time | "Fourteen checks, computed once and shown at once. No real money moved. The brain is a rule-based stand-in." |

In Normal mode (about 1:31 at 1x, 1:01 at 1.5x, 0:46 at 2x) the "Tab shown" in brackets is not on screen: approve with the buttons on the owner's chat message, read Khata answers in the chat, and the crash result as money lines in the Activity log. The Eval scores and Run log beats only open Developer-mode tabs, so Play demo skips them; stop the recording after the crash beat, or say the last two lines over the Activity log. For the full run with every tab (1:47 at 1x, 1:12 at 1.5x, 0:54 at 2x), open `?dev=1&present=1`.

The owner and customer see short friendly sentences with no internal ids; the technical wording stays in the Activity log. In Developer mode the **Raw replies** checkbox (on by default there) switches the chat bubbles between the raw replies and the friendly sentences. Refund messages still carry the order number (`ord-34`), because the parser needs it to know which order is meant.

Controls while recording: Pause and Resume (the one button in the top bar). The top bar also has a 1x, 1.5x and 2x speed selector. Step, Stop and the 0.5x to 2x speed buttons are in Developer mode; both selectors set the same speed. The Run log beat shows the last computed result at once (the server computes it when it starts); the Re-run button recomputes it in a few seconds, and autoplay never presses it.

## Full tour (about 2:30 at 1x, 1:40 at 1.5x, 1:15 at 2x)

The **Full tour** button next to Play demo (or `http://127.0.0.1:4173/?present=1&tour=1`, which starts it on load) runs 17 beats and respects the speed selector. Play demo above is unchanged. It starts in Normal mode, resets the demo data, and covers what the 9-beat demo does not:

| Time (1x) | Beat | What you see |
|---|---|---|
| 0:00 | Morning briefing | Hinglish briefing in the owner chat |
| 0:09 | Hinglish and rupee parsing | Rahul types `parso tak 1k bhej dunga`, then `haan`: ₹1000 by 22 Dec |
| 0:21 | Promise proof | `Rahul ne kya bola tha?` quotes his exact words |
| 0:33 | Khata aging | `Amit ka kitna baaki hai?`: ₹400, oldest bill 19 days old |
| 0:44 | Payment reconciliation | `Rahul ne 500 bheje` becomes a pending record; no money moves, and it stays pending |
| 0:55 | Follow-up and quiet hours | `Amit ko yaad dila do`; the clock is set to 21:30; Approve: the item is held |
| 1:08 | Delivered next morning | Clock to 09:05 the next day: the reminder lands in Amit's chat |
| 1:18 | Follow-up ladder | A second `Amit ko yaad dila do` drafts a firmer reminder |
| 1:28 | Customer self-service | Priya asks `mera kitna baaki hai?` and sees only her own balance |
| 1:39 | Charge on a paid order | `ord-34 pe 500 charge kar do` is refused: already paid in full |
| 1:51 | Valid refund approved | `ord-34 ka 200 wapas kar do`, Approve: executed once in the sandbox |
| 2:03 | Duplicate refund refused | The same message again: refused as a duplicate |
| 2:13 to 2:30 | Developer tabs | Switches to Developer mode and shows Inbox, Khata, Trace, Evals (85/85 main, 16/17 held-out) and Run log (14 of 14), 3 seconds each |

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
