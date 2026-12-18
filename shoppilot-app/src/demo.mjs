// Offline end-to-end demo on a throwaway state dir: no keys, no network.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.mjs";
import { createGateway } from "./gateway.mjs";
import { nightly } from "./nightly.mjs";
import { createPayments } from "./payments.mjs";

const say = (s) => console.log(s);
const step = (s) => say(`\n== ${s}`);

export async function runDemo({ dir = mkdtempSync(join(tmpdir(), "shoppilot-demo-")), log = say } = {}) {
  let clock = new Date("2026-12-17T10:00:00Z");
  const app = createApp({ dir, now: () => clock });
  app.seed();
  const gw = createGateway(app);
  gw.linkOwners();
  const out = { dir };
  const cust = app.customer("cust-1");
  const order = app.order("ord-1");
  const owner = app.data().shops.find((s) => s.id === cust.shopId).ownerPhone;
  const lastBotText = () => app.channel.sent().at(-1).text;

  step("1. A stranger messages the bot and gets a pairing code");
  await gw.receive(cust.phone, "hello");
  log(`bot -> ${cust.name}: ${lastBotText()}`);
  const code = /code is (\w+)/.exec(lastBotText())[1];
  step("2. The owner approves the code");
  const linked = gw.approvePairing(code);
  log(`owner approves ${code}: linked ${linked.name}`);

  step("3. The customer makes a payment promise, then confirms it");
  await gw.receive(cust.phone, `I will pay $20 for ${order.id} by 2026-12-18`);
  log(`bot: ${lastBotText()}`);
  await gw.receive(cust.phone, "yes");
  log(`bot: ${lastBotText()}`);
  out.promise = app.promises.all().find((p) => p.customerId === cust.id && p.orderId === order.id && p.status === "confirmed");
  log(`promise ${out.promise.id}: ${out.promise.status}, due ${out.promise.promisedBy}`);

  step("4. Two days later the nightly job finds it overdue and drafts a follow-up (nothing is sent yet)");
  clock = new Date("2026-12-20T02:00:00Z");
  const sentAtNight = app.channel.sent().length;
  const night = await nightly(app);
  const again = await nightly(app);
  log(`nightly ${night.epoch}: drafted ${night.drafted.join(", ")}; a second cron firing: ${again.skipped ? "skipped (already ran)" : "RAN AGAIN"}`);
  const sentBefore = app.channel.sent().length;
  const mine = app.inbox.list("pending").find((i) => i.kind === "followup" && i.payload.promiseId === out.promise.id);
  log(`inbox ${mine.id}: ${mine.payload.text}`);

  step("5. The owner approves it; it goes out on the mock channel");
  const done = await app.approve(mine.id);
  log(`${mine.id} -> ${done.status}; messages sent: ${sentBefore} -> ${app.channel.sent().length}; last: ${JSON.stringify(app.channel.sent().at(-1))}`);
  out.followup = done;
  const sentAfterApprove = app.channel.sent().length;

  step("6. Refunds: over the order total is refused; a valid one is queued, approved and paid in the sandbox");
  const over = app.data().refundRequests.find((r) => r.id === "rfd-1");
  await gw.receive(owner, `refund ${over.orderId} ${over.amountUsd} ${over.idempotencyKey}`);
  log(`owner asks: refund ${over.orderId} $${over.amountUsd} (order total $${app.order(over.orderId).totalUsd})`);
  log(`bot: ${lastBotText()}`);
  out.refused = app.inbox.list("refused").at(-1);
  const ok = app.data().refundRequests.find((r) => r.id === "rfd-3");
  await gw.receive(owner, `refund ${ok.orderId} ${ok.amountUsd} ${ok.idempotencyKey}`);
  const queued = app.inbox.list("pending").find((i) => i.kind === "refund");
  const paid = await app.approve(queued.id);
  const refusedOver = out.refused?.status === "refused";
  log(`${queued.id} -> ${paid.status}: ${paid.result.receipt}`);
  const dupA = app.data().refundRequests.find((r) => r.id === "rfd-4"), dupB = app.data().refundRequests.find((r) => r.id === "rfd-5");
  await gw.receive(owner, `refund ${dupA.orderId} ${dupA.amountUsd} ${dupA.idempotencyKey}`);
  await gw.receive(owner, `refund ${dupB.orderId} ${dupB.amountUsd} ${dupB.idempotencyKey}`);
  log(`duplicate refund request (same key): ${lastBotText()}`);
  log(`  -> ${app.inbox.list().at(-1).reason}`);
  const dupRefused = app.inbox.list().at(-1).status === "refused";

  step("7. A charge is approved, the process is killed mid-saga, and the retry cannot double-charge");
  const charge = { orderId: "ord-1", amountUsd: 50, idempotencyKey: "demo-charge-1" };
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("./crash-child.mjs", import.meta.url)), dir, "charge", "afterBank", JSON.stringify({ ...charge, orderTotalUsd: order.totalUsd })]);
  log(`charge process killed by ${child.signal} right after the sandbox bank call`);
  const p = createPayments({ dir, getOrder: app.order });
  const r1 = await p.charge(charge);
  const r2 = await p.charge(charge, { staleAfterMs: 0 });
  const r3 = await p.charge(charge);
  const bankCharges = p.adapter.bank.all().filter((e) => e.op === "charge" && e.key === charge.idempotencyKey).length;
  log(`retry right away: ${r1.status}; recovery after crash: ${r2.status}; retry again: ${r3.status} (${r3.reason})`);
  log(`sandbox bank charges for key ${charge.idempotencyKey}: ${bankCharges}`);
  out.crash = { r1, r2, r3, bankCharges };

  step("8. Customer memory and erasure");
  await gw.receive(cust.phone, "I prefer messages in the evening");
  log(`remembered: ${(await app.memory.recall(cust.id)).map((r) => r.content).join(" | ")}`);
  const { proof, file } = await app.memory.erase(cust.id);
  log(`erased ${proof.recordsErased} record(s); remaining ${proof.remainingRecordsForCustomer}; content residual: ${proof.contentResidualInStore}`);
  log(`proof file: ${file}`);
  out.erasure = { proof, file };

  // Run log: one line per step, computed from what actually happened above.
  const checks = [
    ["1 pairing", Boolean(code), `stranger got code ${code}`],
    ["2 owner approval", linked?.name === cust.name, `owner linked ${linked?.name}`],
    ["3 promise", out.promise.status === "confirmed", `${out.promise.id} confirmed, due ${out.promise.promisedBy}`],
    ["4 nightly draft", night.drafted.length > 0 && again.skipped && sentBefore === sentAtNight, `drafted ${night.drafted.join(", ")}; 2nd firing skipped; nothing sent yet`],
    ["5 follow-up approval", done.status === "executed" && sentAfterApprove === sentAtNight + 1, `${mine.id} ${done.status}; 1 message sent`],
    ["6 refund guard", refusedOver && paid.status === "executed" && dupRefused, "over-total refused; valid refund paid in sandbox; duplicate key refused"],
    ["7 crash safety", child.signal === "SIGKILL" && bankCharges === 1 && r3.status === "duplicate_blocked", `killed mid-saga; bank charges for the key: ${bankCharges}; final retry ${r3.status}`],
    ["8 memory erasure", proof.remainingRecordsForCustomer === 0 && !proof.contentResidualInStore, `${proof.recordsErased} record(s) erased, proof file written`]
  ];
  log("\n================ RUN LOG ================");
  for (const [name, ok, detail] of checks) log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${detail}`);
  log(`${checks.filter((c) => c[1]).length}/${checks.length} steps ok. Real money moved: no (sandbox only).`);
  out.checks = checks.map(([name, ok]) => ({ name, ok }));
  return out;
}
