# ShopPilot demo script (2:00 to 3:00)

Runs fully offline. No model, no keys, no WhatsApp. Money moves only in the sandbox ledger.

## Before you record

- [ ] Clean terminal, large font, dark background, window about 100 columns wide.
- [ ] From the repo root (`shoppilot/`), run `./scripts/setup.sh` once beforehand.
- [ ] Then `cd shoppilot-app`.
- [ ] No keys or `.env` needed. Nothing to push; the demo only writes to a temp folder.
- [ ] Choose a capture method (below) and do one dry run.

**Capture method.** Either:
- **Live:** run `pnpm demo` once, let it finish, then scroll up to each step while you talk. The whole run takes a few seconds, so keep the scroll slow.
- **Pre-recorded output (safer):** run `pnpm demo | tee demo-run.txt` before recording, then on camera show that file with `less`. Narrate over it.

## Script

| Time | On screen | Command (from `shoppilot-app/`) | Say |
|---|---|---|---|
| 0:00 to 0:20 | Title line or blank terminal | none | "Small shops chase late payments over WhatsApp. A wrong refund or a double charge costs them real money." |
| 0:20 to 0:50 | Step 3 to 5 output: promise confirmed, nightly draft, owner approval | `pnpm demo` (scroll to `== 3.` to `== 5.`) | "A customer promises to pay. The nightly job drafts a reminder, but sends nothing. The owner approves it, and only then it goes out on the mock channel." |
| 0:50 to 1:15 | Step 6: `owner asks: refund ord-2 $60 (order total $45)` and `Refused:` line | same run (scroll to `== 6.`) | "The owner asks for a $60 refund on a $45 order. The system refuses it before anything is queued." |
| 1:15 to 1:40 | Step 6: duplicate line `Refused: duplicate of inb-8 (same idempotency key)` | same run | "Same key sent twice: the second request is refused as a duplicate." |
| 1:40 to 2:05 | Step 7: `killed by SIGKILL`, then the retry lines (`in_flight`, `resumed`, `duplicate_blocked`), then `sandbox bank charges for key demo-charge-1: 1` | same run (scroll to `== 7.`) | "The charge process is killed in the middle of the payment. On retry, the bank still holds one charge. Crash-resume finishes the work once, and a second charge with the same key is blocked as a duplicate." |
| 2:05 to 2:25 | Eval summary: `pass rate 38/41 (92.7%)` and the three category lines | `pnpm evals` | "We score 41 cases offline. 38 pass, 92.7 percent. Before the fixes it was 20 of 41, after the first round 26, now 38. Three cases still fail, and the known limitations say why." |
| 2:25 to 2:45 | RUN LOG block, ending `8/8 steps ok. Real money moved: no (sandbox only).` | `pnpm demo` (scroll to the bottom) | "The end-of-run log: eight checks, all pass. Real money moved: no. It is a sandbox." |
| 2:45 to 3:00 | Close on the RUN LOG | none | "This is an offline stand-in for the brain. WhatsApp and the model are not connected yet. That is the next step." |

Total: about 2:45 of narration plus pauses. Stay between 2:00 and 3:00.

## Notes for the narrator

- Keep the words short. Do not say "AI-powered".
- Say "stand-in" or "rule-based" when you talk about the brain. Do not call it a model.
- The step numbers and text above are what `pnpm demo` prints today. If the wording changes, quote what is on screen.
- If a step fails on camera, stop and rerun. Do not edit the output.

## Other commands you can show if asked

- `pnpm test`: 52 tests, all pass.
- `node evals/run.mjs --json out.json`: writes the full per-case results.
