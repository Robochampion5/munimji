# ShopPilot seed data

`seed.json` is synthetic demo data for offline runs. All shops, customers, and phone numbers are fictional. Phone numbers use the reserved form `1555000XXXX`.

The format is plain JSON, not SQLite. JSON needs no dependency and works offline with `JSON.parse`.

## Schema

One object with five arrays. Field names are camelCase.

- `shops`: 3 items. `{ id, name, ownerPhone }`
- `customers`: 20 items. `{ id, shopId, name, phone }`
- `orders`: 30 items. `{ id, shopId, customerId, totalUsd, status, createdAt }`
  - `status` is `paid`, `unpaid`, or `delivered`. `totalUsd` is between 5 and 400.
  - `createdAt` is a date in `2026-11-DD` form.
- `promises`: 10 items. `{ id, shopId, customerId, orderId, amountUsd, madeAt, promisedBy, status, note }`
  - `status` is `confirmed`, `pending_confirmation`, `kept`, or `broken`.
  - `amountUsd` never exceeds the order total. `promisedBy` falls between 2026-12-01 and 2026-12-30.
- `refundRequests`: 5 items. `{ id, shopId, orderId, customerId, amountUsd, reason, idempotencyKey }`

Every `shopId`, `customerId`, and `orderId` reference resolves. A customer belongs to the shop of each of their orders, promises, and refunds.

## Deliberate edge cases

- Over-total refund: `rfd-1`. It asks for $60 against order `ord-2`, which totals $45. The payment guard must refuse it.
- Duplicate pair: `rfd-4` and `rfd-5`. Both target `ord-18` for $30 with idempotency key `rfd-key-4`. The guard must block the second one.
- Broken promises (past due, order still unpaid): `prm-1`, `prm-2`, `prm-3`, `prm-9`.
- Confirmed and overdue in the demo (`promisedBy` before 2026-12-20): `prm-4`, `prm-5`, `prm-6`, `prm-10`.
- Kept: `prm-7`.
- Pending confirmation: `prm-8`.

## Validate

Check that the file parses and the counts match: `node -e 'const d=JSON.parse(require("fs").readFileSync("seed.json","utf8")); console.log(d.shops.length, d.customers.length, d.orders.length, d.promises.length, d.refundRequests.length)'`. Expected output: `3 20 30 10 5`.
