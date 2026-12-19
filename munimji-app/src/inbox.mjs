// Approval inbox (cookbook 13 pattern): risky tools never act, they queue; a human decides by id.
// Each item: pending -> approved|denied -> executed|failed. Only a pending item can be decided, so a second approve is a no-op error.
import { join } from "node:path";
import { jsonFile } from "./store.mjs";

export function createInbox(dir, { now = () => new Date() } = {}) {
  const file = jsonFile(join(dir, "inbox.json"), { seq: 0, items: [] });
  const stamp = () => now().toISOString();
  return {
    add({ kind, summary, payload, status = "pending", reason }) {
      return file.update((db) => {
        const item = { id: `inb-${++db.seq}`, kind, status, summary, payload, reason, createdAt: stamp() };
        db.items.push(item);
        return item;
      });
    },
    list: (status) => file.read().items.filter((i) => status === undefined || i.status === status),
    get: (id) => file.read().items.find((i) => i.id === id),
    decide(id, status) {
      return file.update((db) => {
        const item = db.items.find((i) => i.id === id);
        if (!item) throw new Error(`No inbox item ${id}`);
        if (item.status !== "pending") throw new Error(`${id} is already ${item.status}`);
        Object.assign(item, { status, decidedAt: stamp() });
        return { ...item };
      });
    },
    // Erasure: blank the customer's message text and source in queued items (amounts and statuses stay).
    scrub: (customerId) => file.update((db) => {
      let n = 0;
      for (const i of db.items) if (i.payload?.customerId === customerId) { for (const k of ["text", "source"]) if (i.payload[k] != null) { i.payload[k] = null; n++; } }
      return n;
    }),
    finish: (id, status, result) => file.update((db) => Object.assign(db.items.find((i) => i.id === id), { status, result }))
  };
}
