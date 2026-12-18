# ShopPilot demo script (about 3:00)

Runs fully offline. No model, no keys, no WhatsApp. Money moves only in the sandbox ledger.

## Before you record

- [ ] Clean terminal, large font, dark background, window about 100 columns wide.
- [ ] From the repo root (`shoppilot/`), run `./scripts/setup.sh` once beforehand.
- [ ] Then `cd shoppilot-app`.
- [ ] No keys or `.env` needed. The demo only writes to a temp folder.
- [ ] Choose a capture method (below) and do one dry run.

**Capture method.** Either:
- **Live:** run `pnpm demo` once, let it finish, then scroll up to each step while you talk. The whole run takes a few seconds, so keep the scroll slow.
- **Pre-recorded output (safer):** run `pnpm demo | tee demo-run.txt` before recording, then on camera show that file with `less`. Narrate over it.

## Script

| Time | On screen | Command (from `shoppilot-app/`) | Say |
|---|---|---|---|
| 0:00 to 0:20 | Title line or blank terminal | none | "Small shops chase late payments over WhatsApp. A wrong refund or a double charge costs them real money." |
| 0:20 to 0:50 | Step 3 to 5 output: promise confirmed, nightly draft, owner approval | `pnpm demo` (scroll to `== 3.` to `== 5.`) | "A customer promises to pay. The nightly job drafts a reminder, but sends nothing. The owner approves it, and only then it goes out on the mock channel." |
| 0:50 to 1:10 | Step 6: `owner asks: refund ord-2 $60 (order total $45)` and `Refused:` line | same run (scroll to `== 6.`) | "The owner asks for a $60 refund on a $45 order. The system refuses it before anything is queued." |
| 1:10 to 1:30 | Step 6: duplicate line `Refused: duplicate of inb-8 (same idempotency key)` | same run | "Same key sent twice: the second request is refused as a duplicate." |
| 1:30 to 1:50 | Step 7: `killed by SIGKILL`, then the retry lines (`in_flight`, `resumed`, `duplicate_blocked`), then `sandbox bank charges for key demo-charge-1: 1` | same run (scroll to `== 7.`) | "The charge process is killed in the middle of the payment. On retry, the bank still holds one charge. Crash-resume finishes the work once, and a second charge with the same key is blocked as a duplicate." |
| 1:50 to 2:20 | Steps 9 to 11: the Hinglish briefing, `bot: Noted prm-3: 500 by 2026-12-21.` and the proof line quoting `"main kal 500 bhej dunga"` | same run (scroll to `== 9.` to `== 11.`) | "Now a day in a Hindi-speaking shop. The briefing, a promise in Hinglish, and proof of exactly what the customer said. Amounts and dates are worked out in code." |
| 2:20 to 2:40 | Steps 12 and 13: the Hinglish follow-up draft with the `[SANDBOX payment link, not real]` line, then the payment record approved | same run (scroll to `== 12.` to `== 13.`) | "The owner asks for a reminder. It is only a draft until approved. A payment record moves no money, it just marks the promise kept." |
| 2:40 to 2:55 | Eval summary: `pass rate 82/85 (96.5%), mean score 0.995` | `pnpm evals` | "85 cases offline, 82 pass. Three older cases still fail, and the limitations say why." |
| 2:55 to 3:10 | RUN LOG ending `14/14 steps ok. Real money moved: no (sandbox only).` | `pnpm demo` (scroll to the bottom) | "Fourteen checks, all pass. Real money moved: no. It is a sandbox, and the brain is a rule-based stand-in. WhatsApp and a model are the next step." |

Total: about 3:00. To land nearer 2:30, skip the 1:10 to 1:30 duplicate-key row.

## Notes for the narrator

- Keep the words short. Do not say "AI-powered".
- Say "stand-in" or "rule-based" when you talk about the brain. Do not call it a model.
- The step numbers and text above are what `pnpm demo` prints today. If the wording changes, quote what is on screen.
- If a step fails on camera, stop and rerun. Do not edit the output.

## Other commands you can show if asked

- `pnpm test`: 190 tests, all pass.
- `pnpm briefing`: the owner's morning briefing for each shop.
- `node evals/run.mjs --json out.json`: writes the full per-case results.
