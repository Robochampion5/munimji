// Customer erasure: removes personal data and message content, keeps anonymised financial totals.
// Kept: orders, order totals, ledger rows, promise amounts and statuses. Removed: see the list returned.
import { randomBytes } from "node:crypto";
import { otlpSpan, sendSpans, tracesSent, trajectDb } from "./futureagi.mjs";
import { SecError } from "./security/errors.mjs";
import { cleanDisk, eraseTraces } from "./trajectdb.mjs";

export async function eraseCustomer(app, customerId, { gateway, traces, onChats } = {}) {
  const c = app.customer(customerId);
  if (!c || c.id !== customerId) throw new Error(`no customer ${customerId}`);
  const phone = c.phone;
  // Taken before the record is wiped. An already erased record has no name left to match.
  const terms = c.erased ? [] : [c.name, c.name.split(" ")[0], phone, String(phone ?? "").slice(-10)];
  // TrajectDB goes first: if it fails nothing local is wiped, so running erase again can still match by name.
  const db = trajectDb();
  let trajectTraces = null, trajectDisk = null; // null = TrajectDB is off
  if (db) {
    await tracesSent();
    try { trajectTraces = await eraseTraces(db, { shopId: c.shopId, customerId: c.id, terms }); }
    catch (e) { throw new SecError(502, "not_erased", `${c.id} was NOT erased: ${e.message}. The local record is unchanged; fix TrajectDB and run erase again.`); }
    // The traces are gone from here on, so a failed cleanup does not stop the erasure. It is reported, and erase can be run again.
    try {
      await cleanDisk(db, () => sendSpans(db, db.project, [otlpSpan({ traceId: randomBytes(16).toString("hex"), name: "erase cleanup marker", start: Date.now(), attributes: {} })]));
      trajectDisk = "disk cleanup ran. It covers TrajectDB's log archive only if TrajectDB was started with TRAJECTDB_WAL_ARCHIVE_MAX_SEGMENTS=1; without that, text may still be on disk. Backups are not covered.";
    } catch (e) { trajectDisk = `deleted, but text may still be on disk: ${e.message}. Run erase again to retry the cleanup.`; }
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
  return { erased: true, customerId: c.id, recordsErased: proof.recordsErased, promisesScrubbed, receiptsScrubbed, inboxScrubbed, tracesDropped, trajectTraces, trajectDisk, proofFile: file };
}
