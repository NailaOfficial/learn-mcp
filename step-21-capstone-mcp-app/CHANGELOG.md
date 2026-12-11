# Changelog

## 1.1.0 (client changes for Salman Rashid, a building-material shop)

- Staff (role member) no longer receive purchase rates (unit cost), what stock is worth, line amounts or order totals. This is done on the server for every tool that could return money (`src/money.ts`), so the numbers are not in the structured result, not in the text and not in a widget's data. The admin sees everything as before. An error message for a member names no amount.
- New stock-movement reason `damaged` (migration 0005): broken or spoiled goods are taken out of stock as their own record, with an audit row. It is not counted as a sale.
- 117 tests (11 new, in `test/worker/money.test.ts`). Migration 0005 changes three CHECK constraints on `stock_movements`; it is not undone by rolling the Worker back.

## 1.0.0 (step 21)

First release of Stockroom Inventory: 12 inventory tools, 4 widgets, the weekly-reorder-review skill and company playbook, per-user rate limits in a Durable Object, audit log, confirmation before cancelling a purchase order. Migrations 0001 to 0004. To undo: roll the Worker back (RELEASE.md); migrations are not undone.
