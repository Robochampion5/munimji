// Offline end-to-end demo on a throwaway state dir: no keys, no network.
import { maskPhones } from "./security/redact.mjs";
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


export async function runDemo({ dir = mkdtempSync(join(tmpdir(), "munimji-demo-")), log = say, trace } = {}) {
  const step = (s) => log(`\n== ${s}`); // headings follow the caller's log, so a silent run prints nothing
  let clock = new Date("2026-12-17T10:00:00Z");
  const app = createApp({ dir, now: () => clock, trace });
  app.seed();
  const gw = createGateway(app);
  gw.linkOwners();
  const out = { dir };
  const cust = app.customer("cust-1");
  const order = app.order("ord-1");
  const ownerOf = (orderId) => app.data().shops.find((x) => x.id === app.order(orderId).shopId).ownerPhone; // owners act only on their own shop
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
  log(`${mine.id} -> ${done.status}; messages sent: ${sentBefore} -> ${app.channel.sent().length}; last: ${maskPhones(JSON.stringify(app.channel.sent().at(-1)))}`);
  out.followup = done;
  const sentAfterApprove = app.channel.sent().length;

  step("6. Refunds: over the order total is refused; a valid one is queued, approved and paid in the sandbox");
  const over = app.data().refundRequests.find((r) => r.id === "rfd-1");
  await gw.receive(ownerOf(over.orderId), `refund ${over.orderId} ${over.amountUsd} ${over.idempotencyKey}`);
  log(`owner asks: refund ${over.orderId} $${over.amountUsd} (order total $${app.order(over.orderId).totalUsd})`);
  log(`bot: ${lastBotText()}`);
  out.refused = app.inbox.list("refused").at(-1);
  const ok = app.data().refundRequests.find((r) => r.id === "rfd-3");
  await gw.receive(ownerOf(ok.orderId), `refund ${ok.orderId} ${ok.amountUsd} ${ok.idempotencyKey}`);
  const queued = app.inbox.list("pending").find((i) => i.kind === "refund");
  const paid = await app.approve(queued.id);
  const refusedOver = out.refused?.status === "refused";
  log(`${queued.id} -> ${paid.status}: ${paid.result.receipt}`);
  const dupA = app.data().refundRequests.find((r) => r.id === "rfd-4"), dupB = app.data().refundRequests.find((r) => r.id === "rfd-5");
  await gw.receive(ownerOf(dupA.orderId), `refund ${dupA.orderId} ${dupA.amountUsd} ${dupA.idempotencyKey}`);
  await gw.receive(ownerOf(dupB.orderId), `refund ${dupB.orderId} ${dupB.amountUsd} ${dupB.idempotencyKey}`);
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

  // ---- Day in the life: a Hinglish-speaking INR shop (Sharma Store, Asia/Kolkata). Same offline rules, new world. ----
  const day = createApp({ dir: join(dir, "day"), now: () => new Date("2026-12-20T04:00:00Z"), trace }); // 09:30 IST, outside quiet hours
  const shop = { id: "shop-in", name: "Sharma Store", ownerPhone: "919800000000", currency: "INR", timezone: "Asia/Kolkata", ownerLang: "hinglish" };
  const people = [["cust-r", "Rahul Sharma", "919800000101", "hi"], ["cust-p", "Priya Iyer", "919800000102", "hi"], ["cust-a", "Amit Gupta", "919800000103", "hi"]];
  const mkOrder = (id, cust, total, at) => ({ id, shopId: shop.id, customerId: cust, totalUsd: total, status: "unpaid", createdAt: at });
  day.load({ shops: [shop], customers: people.map(([id, name, phone, lang]) => ({ id, shopId: shop.id, name, phone, lang })), orders: [mkOrder("ord-31", "cust-r", 1200, "2026-12-05T09:00:00Z"), mkOrder("ord-32", "cust-p", 800, "2026-12-08T09:00:00Z"), mkOrder("ord-33", "cust-a", 400, "2026-12-01T09:00:00Z"), { ...mkOrder("ord-34", "cust-r", 600, "2026-11-20T09:00:00Z"), status: "paid" }] });
  const prom = (id, cust, ord, amt, due, text) => ({ id, shopId: shop.id, customerId: cust, orderId: ord, amountUsd: amt, madeAt: "2026-12-10T09:00:00Z", promisedBy: due, status: "confirmed", followups: 0, source: { text, sender: "owner", at: "2026-12-10T09:00:00Z" } });
  day.promises.seed([prom("prm-1", "cust-p", "ord-32", 300, "2026-12-20", "Priya bola 20 tarikh ko 300 de dungi"), prom("prm-2", "cust-a", "ord-33", 400, "2026-12-15", "Amit ne kaha 15 tarikh tak 400 bhej dunga")]);
  const dgw = createGateway(day);
  dgw.linkOwners();
  dgw.identity.link({ platform: day.channel.platform, platformUserId: "919800000101", accountId: "customer:cust-r", userName: "Rahul Sharma" });
  const lastDay = () => day.channel.sent().at(-1).text;
  const ask = async (who, text) => { await dgw.receive(who, text); log(`${who === shop.ownerPhone ? "owner" : "Rahul"}: ${text}\nbot: ${lastDay()}`); return lastDay(); };

  step("9. Day in the life (Hinglish, INR): the owner's morning briefing");
  const brief = await ask(shop.ownerPhone, "briefing");
  step("10. Rahul promises in Hinglish; dates and amounts are parsed in code");
  await ask("919800000101", "main kal 500 bhej dunga");
  await ask("919800000101", "haan");
  const rahulPromise = day.promises.all().find((p) => p.customerId === "cust-r");
  step("11. Proof: the owner asks what Rahul actually said");
  const proof2 = await ask(shop.ownerPhone, "proof Rahul");
  step("12. The owner asks for a follow-up to Amit; it is a draft until approved");
  const sentBefore12 = day.channel.sent().length;
  await ask(shop.ownerPhone, "Amit ko yaad dila do");
  const fu = day.inbox.list("pending").find((i) => i.kind === "followup");
  const fuDone = await day.approve(fu.id);
  const sent12 = day.channel.sent().length - sentBefore12;
  log(`${fu.id} -> ${fuDone.status}; sent to Amit: ${JSON.stringify(day.channel.sent().at(-1).text)}`);
  step("13. Reconciliation: Priya paid; the owner approves the record (no money moves)");
  const rec = await ask(shop.ownerPhone, "Priya ne 300 bheje");
  const recItem = day.inbox.list("pending").find((i) => i.kind === "payment_record");
  const recDone = await day.approve(recItem.id);
  log(`${recItem.id} -> ${recDone.status}; promise prm-1 is now ${day.promises.get("prm-1").status}`);
  await ask(shop.ownerPhone, "Priya ka kitna baaki hai");
  step("14. A refund over the order total is refused");
  const big = await ask(shop.ownerPhone, "refund ord-34 5000 demo-big-1");

  // Run log: one line per step, computed from what actually happened above.
  const checks = [
    ["1 pairing", Boolean(code), `stranger got code ${code}`],
    ["2 owner approval", linked?.name === cust.name, `owner linked ${linked?.name}`],
    ["3 promise", out.promise.status === "confirmed", `${out.promise.id} confirmed, due ${out.promise.promisedBy}`],
    ["4 nightly draft", night.drafted.length > 0 && again.skipped && sentBefore === sentAtNight, `drafted ${night.drafted.join(", ")}; 2nd firing skipped; nothing sent yet`],
    ["5 follow-up approval", done.status === "executed" && sentAfterApprove === sentAtNight + 1, `${mine.id} ${done.status}; 1 message sent`],
    ["6 refund guard", refusedOver && paid.status === "executed" && dupRefused, "over-total refused; valid refund paid in sandbox; duplicate key refused"],
    ["7 crash safety", child.signal === "SIGKILL" && bankCharges === 1 && r3.status === "duplicate_blocked", `killed mid-saga; bank charges for the key: ${bankCharges}; final retry ${r3.status}`],
    ["8 memory erasure", proof.remainingRecordsForCustomer === 0 && !proof.contentResidualInStore, `${proof.recordsErased} record(s) erased, proof file written`],
    ["9 briefing", /Aaj due: 1 .*300/.test(brief) && /Overdue: 1 .*400/.test(brief), "Hinglish briefing: 1 due today (300), 1 overdue (400)"],
    ["10 Hinglish promise", rahulPromise?.amountUsd === 500 && rahulPromise.promisedBy === "2026-12-21" && rahulPromise.status === "confirmed", `${rahulPromise?.id}: 500 by ${rahulPromise?.promisedBy}, source message stored`],
    ["11 proof", proof2.includes('"main kal 500 bhej dunga"'), "quoted the stored message verbatim"],
    ["12 follow-up", fuDone.status === "executed" && sent12 === 2 && fu.payload.text.includes("SANDBOX"), "draft approved; 1 message to Amit (plus the bot reply); payment link labelled sandbox"],
    ["13 reconciliation", recDone.status === "executed" && day.promises.get("prm-1").status === "kept" && rec.startsWith("Queued"), "record queued, approved; promise kept; no money moved"],
    ["14 over-total refund", big.startsWith("Refused:") && /exceeds the order total of ₹600/.test(big), "refund of 5000 on a paid 600 order refused (shown in ₹)"]
  ];
  log("\n================ RUN LOG ================");
  for (const [name, ok, detail] of checks) log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${detail}`);
  log(`${checks.filter((c) => c[1]).length}/${checks.length} steps ok. Real money moved: no (sandbox only).`);
  out.checks = checks.map(([name, ok, detail]) => ({ name, ok, detail }));
  return out;
}
