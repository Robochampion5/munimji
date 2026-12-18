// Payment guard + saga (cookbook 42). Every payment is a journaled saga keyed by its idempotency key.
// Real money never moves: the only adapter is a sandbox ledger file. PAYMENTS_MODE=live selects a live adapter,
// and Phase 1 ships no processor behind it, so even that throws.
import { join } from "node:path";
import {
  FileOmegaDurableTaskJournalStore,
  planOmegaDurableTaskRecovery,
  runOmegaDurableTaskEpoch
} from "@omega/core";
import { jsonl } from "./store.mjs";
import { fmtMoney, toMinor } from "./money.mjs";

export class PaymentsLiveDisabled extends Error {}

export function createPaymentAdapter({ dir, env = process.env }) {
  if (env.PAYMENTS_MODE === "live") {
    const off = () => { throw new PaymentsLiveDisabled("PAYMENTS_MODE=live but no live processor is configured (Phase 1 is sandbox only)."); };
    return { mode: "live", charge: off, refund: off };
  }
  const bank = jsonl(join(dir, "payments", "bank.jsonl"));
  // The sandbox bank is idempotent on key, like real processors: a replayed call returns the first result.
  const once = (op, prefix) => ({ key, orderId, amountUsd }) => {
    const prior = bank.all().find((e) => e.op === op && e.key === key);
    if (prior) return { id: prior.id, deduped: true };
    const id = `${prefix}_${key}`;
    bank.append({ system: "sandbox-bank", op, key, id, orderId, amountUsd });
    return { id, deduped: false };
  };
  return { mode: "sandbox", bank, charge: once("charge", "ch"), refund: once("refund", "re") };
}

// Pure rules. `order` = { totalUsd }; `settledUsd` = what this kind of payment already moved on the order.
// `collectedUsd` = money actually collected on the order. Unset means the order total, except an unpaid order, which has nothing.
// A charge may collect at most total - collected - pendingUsd (pending = approved or queued charges not yet in the ledger).
export function checkPayment(kind, { order, amountUsd, settledUsd = 0, currency = "USD", collectedUsd, pendingUsd = 0 }) {
  const m = (x) => fmtMoney(toMinor(x), currency);
  if (!order) return "order not found";
  // Refunds keep the old rule (any non-unpaid order counts as collected); charges treat only paid/delivered as fully collected.
  const full = kind === "charge" ? ["paid", "delivered"].includes(order.status) : order.status !== "unpaid";
  const collected = collectedUsd ?? (full ? order.totalUsd : 0);
  if (kind === "charge" && Math.round(collected * 100) >= Math.round(order.totalUsd * 100)) return `this order is already paid in full (${m(order.totalUsd)}), so there is nothing to charge`;
  if (kind === "refund" && collected <= 0) return "this order has not been paid, so there is nothing to refund";
  if (!(Number.isFinite(amountUsd) && amountUsd > 0)) return "amount must be a positive number";
  if (amountUsd > order.totalUsd) return `${kind} of ${m(amountUsd)} exceeds the order total of ${m(order.totalUsd)}`;
  if (kind === "charge") {
    const left = Math.round((order.totalUsd - collected - pendingUsd) * 100);
    return Math.round(amountUsd * 100) > left ? `charge of ${m(amountUsd)} plus ${m(collected + pendingUsd)} already collected or waiting exceeds the order total of ${m(order.totalUsd)} (${m(Math.max(left, 0) / 100)} still open)` : null;
  }
  // Whole cents, so 33.33 + 66.67 is exactly 100.00 and 33.33 + 66.68 is a cent over.
  if (Math.round((settledUsd + amountUsd) * 100) > Math.round(collected * 100)) {
    return `${kind} of ${m(amountUsd)} plus ${m(settledUsd)} already ${kind === "charge" ? "charged" : "refunded"} exceeds the ${collected === order.totalUsd ? "order total" : "amount collected"} of ${m(collected)}`;
  }
  return null;
}

const STEPS = (kind) => [kind === "charge" ? "charge-card" : "refund-card", "record-ledger", "receipt"];

export function createPayments({ dir, adapter = createPaymentAdapter({ dir }), getOrder, currencyOf = () => "USD", collectedOf = () => undefined, hooks = {}, reserved = () => 0 }) {
  const journal = new FileOmegaDurableTaskJournalStore(join(dir, "payments", "journal.json"));
  const ledger = jsonl(join(dir, "payments", "ledger.jsonl"));
  const settled = (kind, orderId) => ledger.all().filter((e) => e.kind === kind && e.orderId === orderId).reduce((s, e) => s + e.amountUsd, 0);

  function steps(kind, req) {
    const { idempotencyKey: key, orderId, amountUsd } = req;
    return [
      {
        stepId: STEPS(kind)[0], stepKind: "activity", input: { orderId, amountUsd },
        handler: () => {
          const r = adapter[kind]({ key, orderId, amountUsd });
          hooks.afterBank?.(kind);
          return { result: { id: r.id, amountUsd } };
        }
      },
      {
        stepId: "record-ledger", stepKind: "activity",
        handler: () => {
          if (!ledger.all().some((e) => e.kind === kind && e.key === key)) ledger.append({ kind, key, orderId, amountUsd });
          hooks.afterLedger?.(kind);
          return { result: { recorded: true } };
        }
      },
      {
        stepId: "receipt", stepKind: "compute",
        handler: ({ priorResults }) => ({ result: `${kind} ${priorResults[STEPS(kind)[0]].id}: ${fmtMoney(toMinor(amountUsd), currencyOf(orderId))} on ${orderId}` })
      }
    ];
  }

  async function pay(kind, req, { staleAfterMs = 60_000 } = {}) {
    const { idempotencyKey: key, orderId, amountUsd } = req;
    if (!key) return { ok: false, status: "refused", reason: "idempotencyKey is required" };
    if (adapter.mode === "live") return { ok: false, status: "refused", reason: "PAYMENTS_MODE=live but no live processor is configured (Phase 1 is sandbox only)" };
    const taskId = `${kind}-${key}`, epochId = "attempt-1";
    const records = await journal.list({ taskId });
    const done = STEPS(kind).every((id) => records.find((r) => r.stepId === id)?.status === "succeeded");
    if (done) {
      const prior = ledger.all().find((e) => e.kind === kind && e.key === key);
      const same = prior && prior.orderId === orderId && prior.amountUsd === amountUsd;
      return { ok: false, status: "duplicate_blocked", reason: same ? `${kind} with key ${key} already completed` : `key ${key} was already used for a different ${kind}` };
    }
    // `reserved` = other requests for the same order that were approved, or queued earlier, and have not reached the ledger yet.
    // Guard runs only for new work: a resumed saga was already checked, and its own ledger row must not count against it.
    if (records.length === 0) {
      const reason = checkPayment(kind, { order: getOrder(orderId), amountUsd, settledUsd: settled(kind, orderId) + reserved({ kind, orderId, key }), pendingUsd: reserved({ kind, orderId, key }), currency: currencyOf(orderId), collectedUsd: collectedOf(orderId) });
      if (reason) return { ok: false, status: "refused", reason };
    }
    let takeOverStepIds = [];
    if (records.length > 0) {
      const plan = await planOmegaDurableTaskRecovery({ taskId, epochId, journal, expectedStepIds: STEPS(kind), planId: `${taskId}:recovery`, staleAfterMs });
      takeOverStepIds = plan.unsafeStartedStepIds ?? [];
    }
    const run = await runOmegaDurableTaskEpoch({ taskId, epochId, steps: steps(kind, req), journal, takeOverStepIds });
    if (run.status !== "succeeded") {
      // A step claimed by a crashed (or still-running) attempt is refused until its claim goes stale.
      if (records.length > 0 && takeOverStepIds.length === 0) return { ok: false, status: "in_flight", reason: "a previous attempt may still be running; retry after the stale window" };
      return { ok: false, status: "failed", reason: `saga ${run.status}` };
    }
    return { ok: true, status: records.length ? "resumed" : kind === "charge" ? "charged" : "refunded", receipt: run.steps.at(-1).result, replayed: run.steps.filter((s) => s.replayed).map((s) => s.stepId) };
  }

  const keyUsed = (kind, key) => ledger.all().find((e) => e.kind === kind && e.key === key);
  return { adapter, journal, settled, keyUsed, ledger: { all: () => ledger.all() }, charge: (r, o) => pay("charge", r, o), refund: (r, o) => pay("refund", r, o) };
}
