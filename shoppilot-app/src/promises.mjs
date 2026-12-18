// Promise tracker. A promise starts pending_confirmation (cookbook 38: the customer is asked to confirm and the
// run parks until they answer), becomes confirmed on "yes", and is flagged overdue by the nightly job.
import { join } from "node:path";
import { jsonFile } from "./store.mjs";

export function createPromises(dir, { now = () => new Date() } = {}) {
  const file = jsonFile(join(dir, "promises.json"), { seq: 0, promises: [] });
  return {
    all: () => file.read().promises,
    get: (id) => file.read().promises.find((p) => p.id === id),
    seed: (promises) => file.write({ seq: promises.length, promises }),
    record({ shopId, customerId, orderId, amountUsd, promisedBy, status = "pending_confirmation", source }) {
      return file.update((db) => {
        const p = { id: `prm-${++db.seq}`, shopId, customerId, orderId, amountUsd, madeAt: now().toISOString(), promisedBy, status, followups: 0, ...(source && { source }) };
        db.promises.push(p);
        return p;
      });
    },
    confirmLatest: (customerId) =>
      file.update((db) => {
        const p = db.promises.filter((x) => x.customerId === customerId && x.status === "pending_confirmation").at(-1);
        if (p) p.status = "confirmed";
        return p;
      }),
    // Date-only compare: due on the 18th is overdue from the 19th.
    overdue: (at) => file.read().promises.filter((p) => ["confirmed", "overdue"].includes(p.status) && p.promisedBy < at.toISOString().slice(0, 10)),
    update: (id, patch) => file.update((db) => Object.assign(db.promises.find((p) => p.id === id), patch))
  };
}
