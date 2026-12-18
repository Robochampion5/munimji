# ShopPilot demo script (2:45 or less)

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
| 0:00 to 0:12 | Blank terminal | none | "Small shops chase late payments over WhatsApp. A wrong refund or a double charge costs real money." |
| 0:12 to 0:35 | Steps 3 to 5: promise confirmed, nightly draft, owner approval | `pnpm demo` (scroll to `== 3.` to `== 5.`) | "A customer promises to pay. The nightly job drafts a reminder but sends nothing. Only the owner's approval sends it." |
| 0:35 to 0:55 | Step 6: `owner asks: refund ord-2 $60 (order total $45)` and the `Refused:` line | same run (scroll to `== 6.`) | "A $60 refund on a $45 order is refused before anything is queued." |
| 0:55 to 1:15 | Step 7: `killed by SIGKILL`, then `in_flight`, `resumed`, `duplicate_blocked`, then `sandbox bank charges for key demo-charge-1: 1` | same run (scroll to `== 7.`) | "The charge process is killed mid-payment. After the retry the bank still holds exactly one charge." |
| 1:15 to 1:45 | Steps 9 to 11: the Hinglish briefing, `bot: Noted prm-3: ₹500 by 2026-12-21.` and the proof line quoting `"main kal 500 bhej dunga"` | same run (scroll to `== 9.` to `== 11.`) | "Now a day in a Hindi-speaking shop: the briefing, a promise in Hinglish, and proof of exactly what the customer said. Amounts and dates are worked out in code." |
| 1:45 to 2:10 | Steps 12 and 13: the follow-up draft with the `[SANDBOX payment link, not real]` line, then the payment record approved | same run (scroll to `== 12.` to `== 13.`) | "A reminder is only a draft until the owner approves it. A payment record moves no money; it marks the promise kept." |
| 2:10 to 2:25 | Step 14: `Refused: refund of ₹5000 exceeds the order total of ₹600` | same run (scroll to `== 14.`) | "Over-total refunds are refused here too, in the shop's own currency." |
| 2:25 to 2:45 | `pass rate 85/85 (100.0%), mean score 1`, then `held-out pass rate 16/17 (94.1%)`; then the RUN LOG ending `14/14 steps ok. Real money moved: no (sandbox only).` | `pnpm evals`, then the end of `pnpm demo` | "85 offline cases pass, and 16 of 17 unseen messages. Fourteen demo checks pass. No real money moved; the brain is a rule-based stand-in." |

Total: 2:45. To land nearer 2:15, drop the 0:55 to 1:15 crash row.

## Notes for the narrator

- Keep the words short. Do not say "AI-powered".
- Say "stand-in" or "rule-based" when you talk about the brain. Do not call it a model.
- The step numbers and text above are what `pnpm demo` prints today. If the wording changes, quote what is on screen.
- If a step fails on camera, stop and rerun. Do not edit the output.

## Other commands you can show if asked

- `pnpm test`: 199 tests, all pass.
- `pnpm briefing`: the owner's morning briefing for each shop.
- `node evals/run.mjs --json out.json`: writes the full per-case results.
