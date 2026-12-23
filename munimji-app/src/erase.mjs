// Customer erasure: removes personal data and message content, keeps anonymised financial totals.
// Kept: orders, order totals, ledger rows, promise amounts and statuses. Removed: see the list returned.
import { tracesSent, trajectDb } from "./futureagi.mjs";
import { SecError } from "./security/errors.mjs";
import { eraseTraces } from "./trajectdb.mjs";

export async function eraseCustomer(app, customerId, { gateway, traces, onChats } = {}) {
  const c = app.customer(customerId);
  if (!c || c.id !== customerId) throw new Error(`no customer ${customerId}`);
  const phone = c.phone;
  // Taken before the record is wiped. An already erased record has no name left to match.
  const terms = c.erased ? [] : [c.name, c.name.split(" ")[0], phone, String(phone ?? "").slice(-10)];
  // TrajectDB goes first: if it fails nothing local is wiped, so running erase again can still match by name.
  const db = trajectDb();
  let trajectTraces = null; // null = TrajectDB is off
  if (db) {
    await tracesSent();
    try { trajectTraces = await eraseTraces(db, { shopId: c.shopId, customerId: c.id, terms }); }
    catch (e) { throw new SecError(502, "not_erased", `${c.id} was NOT erased: ${e.message}. The local record is unchanged; fix TrajectDB and run erase again.`); }
  }
  const { proof, file } = await app.memory.erase(c.id);
  let promisesScrubbed = 0;
  for (const p of app.promises.all()) if (p.customerId === c.id && p.source != null) { app.promises.update(p.id, { source: null }); promisesScrubbed++; }
  const receiptsScrubbed = app.receipts.scrub?.(c.id) ?? 0;
  const inboxScrubbed = app.inbox.scrub?.(c.id) ?? 0;
  if (phone) app.channel.forget?.(phone);
  gateway?.identity.unlink(app.channel.platform, phone);
  const tracesDropped = traces?.purgeCustomer(c.id, { terms }) ?? 0;
  onChats?.(phone);
  // The record keeps its id (orders point at it) but loses name and phone, so no lookup by name or number finds it again.
  const d = app.data();
  app.load({ ...d, customers: d.customers.map((x) => (x.id === c.id ? { ...x, name: `Erased ${c.id}`, phone: "erased", erased: true } : x)) });
  return { erased: true, customerId: c.id, recordsErased: proof.recordsErased, promisesScrubbed, receiptsScrubbed, inboxScrubbed, tracesDropped, trajectTraces, proofFile: file };
}
