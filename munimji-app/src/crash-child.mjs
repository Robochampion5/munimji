// Fault injection for tests/demo: run one payment and SIGKILL ourselves at a chosen point.
import { createPayments } from "./payments.mjs";
const [dir, kind, point, reqJson] = process.argv.slice(2);
const req = JSON.parse(reqJson);
const die = (at) => (k) => { if (at === point) process.kill(process.pid, "SIGKILL"); };
const payments = createPayments({ dir, getOrder: () => ({ totalUsd: req.orderTotalUsd }), hooks: { afterBank: die("afterBank"), afterLedger: die("afterLedger") } });
await payments[kind](req);
