// Customer memory (cookbook 24) and verifiable erasure (cookbook 30).
import { join } from "node:path";
import { ensurePrivateDir, writeFileAtomic } from "./security/atomicfile.mjs";
import { FileMemoryStore, createMemoryRecord, memoryDeletionReceiptToJson, verifiablyDeleteMemory, verifiablyEraseMemoryBlock } from "@omega/memory";

export function createMemory(dir, { now = () => new Date() } = {}) {
  const store = new FileMemoryStore(join(dir, "memory.json"));
  const recall = async (customerId) => (await store.list()).filter((r) => r.ownerId === customerId);
  return {
    store,
    recall,
    remember: (customerId, content) =>
      store.put(createMemoryRecord({ scope: "user", ownerId: customerId, kind: "preference", tags: ["preference"], importance: 0.6, content })),
    // Deletes every record and working-memory block the customer owns, then writes a proof file with receipts only (digests, no content).
    async erase(customerId, { reason = "customer erasure request", requestedBy = "owner" } = {}) {
      const records = await recall(customerId);
      const blocks = (await store.listBlocks()).filter((b) => b.ownerId === customerId);
      const receipts = [];
      for (const r of records) {
        const receipt = await verifiablyDeleteMemory(store, r.id, { reason, requestedBy });
        if (!receipt.found || !receipt.verified || receipt.auditContentResidual) throw new Error(`Erasure of ${r.id} is incomplete`);
        receipts.push(memoryDeletionReceiptToJson(receipt));
      }
      const blockReceipts = [];
      for (const b of blocks) {
        const receipt = await verifiablyEraseMemoryBlock(store, b.id, { reason, requestedBy });
        if (!receipt.found || !receipt.verified || receipt.auditContentResidual) throw new Error(`Erasure of block ${b.id} is incomplete`);
        blockReceipts.push(receipt);
      }
      const dump = JSON.stringify({ r: await store.list(), b: await store.listBlocks(), o: await store.listOperations() });
      const proof = {
        customerId, erasedAt: now().toISOString(), reason, requestedBy,
        recordsErased: receipts.length, blocksErased: blockReceipts.length,
        remainingRecordsForCustomer: (await recall(customerId)).length,
        contentResidualInStore: records.some((r) => dump.includes(r.content)),
        receipts, blockReceipts,
        note: "Orders and promises are kept for bookkeeping; backups and exports made earlier are outside erasure."
      };
      ensurePrivateDir(join(dir, "erasure"));
      const file = join(dir, "erasure", `${customerId}-${proof.erasedAt.replace(/[:.]/g, "-")}.json`);
      writeFileAtomic(file, JSON.stringify(proof, null, 2));
      return { proof, file };
    }
  };
}
