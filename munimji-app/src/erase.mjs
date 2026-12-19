// Customer erasure: removes personal data and message content, keeps anonymised financial totals.
// Kept: orders, order totals, ledger rows, promise amounts and statuses. Removed: see the list returned.
export async function eraseCustomer(app, customerId, { gateway, traces, onChats } = {}) {
  const c = app.customer(customerId);
  if (!c || c.id !== customerId) throw new Error(`no customer ${customerId}`);
  const phone = c.phone;
  const { proof, file } = await app.memory.erase(c.id);
  let promisesScrubbed = 0;
  for (const p of app.promises.all()) if (p.customerId === c.id && p.source != null) { app.promises.update(p.id, { source: null }); promisesScrubbed++; }
  const receiptsScrubbed = app.receipts.scrub?.(c.id) ?? 0;
  const inboxScrubbed = app.inbox.scrub?.(c.id) ?? 0;
  if (phone) app.channel.forget?.(phone);
  gateway?.identity.unlink(app.channel.platform, phone);
  const tracesDropped = traces?.purgeCustomer(c.id, { terms: [c.name, c.name.split(" ")[0], phone, String(phone ?? "").slice(-10)] }) ?? 0;
  onChats?.(phone);
  // The record keeps its id (orders point at it) but loses name and phone, so no lookup by name or number finds it again.
  const d = app.data();
  app.load({ ...d, customers: d.customers.map((x) => (x.id === c.id ? { ...x, name: `Erased ${c.id}`, phone: "erased", erased: true } : x)) });
  return { erased: true, customerId: c.id, recordsErased: proof.recordsErased, promisesScrubbed, receiptsScrubbed, inboxScrubbed, tracesDropped, proofFile: file };
}
