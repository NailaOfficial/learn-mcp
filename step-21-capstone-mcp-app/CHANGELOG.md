# Changelog

## 1.2.0 (after the demo to Salman Rashid, 12 December 2026)

- Units: every quantity now comes with its unit in the written answer as well as in the widget (stock list, reorder suggestions, order lines, low-stock panel, recorded movements). Before, the text of `list_products` left the unit out and the model guessed it from the product name.
- Pieces are not boxes: `record_stock_movement` takes `unit_said` (the unit word the user used). If it is not the unit the product is counted in (for example "pieces" for something counted in boxes), nothing is recorded and the answer asks the user which they mean.
- Submitting an order now needs the user's typed approval of the order number (the same confirmation as cancelling), and the answer says plainly that the order is only marked submitted in Stockroom and nothing is sent to the supplier. The tool description used to say "sent to the supplier"; that was wrong and made the model say so.
- Migration 0006: the connector role loses UPDATE on `products` and `suppliers` (except the `active` column, which a row lock needs). No tool changed a rate, but now the database refuses it too. `stock_movements` was already insert-and-read only.
- Only an admin (the owner) can submit a purchase order, whatever the total and even when the approval limit is 0. A member is refused with a 403 before any question is asked, and the order stays a draft. This is checked in the tool and again in `submitPo`. The admin must then type the order number. `po_approval_limit` stays in the settings as a record but no longer decides who may submit.
- The unit-mismatch message is plainer: "This product is counted in pcs. Ask the user to confirm the number of whole pcs; do not convert or guess."
- 128 tests (11 new, `test/worker/staff-flow.test.ts`: staff sale and receive with no money in any answer, pieces versus boxes, typed approval of a submit (staff refused even with the right confirmation; admin with a wrong or missing confirmation submits nothing; admin with the right one submits), and what is NOT supported: no tool to change a rate or delete an entry, and the database role can't either). Run `npm run db:migrate` before deploying; migrations are not undone by rolling the Worker back.

## 1.1.0 (client changes for Salman Rashid, a building-material shop)

- Staff (role member) no longer receive purchase rates (unit cost), what stock is worth, line amounts or order totals. This is done on the server for every tool that could return money (`src/money.ts`), so the numbers are not in the structured result, not in the text and not in a widget's data. The admin sees everything as before. An error message for a member names no amount.
- New stock-movement reason `damaged` (migration 0005): broken or spoiled goods are taken out of stock as their own record, with an audit row. It is not counted as a sale.
- 117 tests (11 new, in `test/worker/money.test.ts`). Migration 0005 changes three CHECK constraints on `stock_movements`; it is not undone by rolling the Worker back.

## 1.0.0 (step 21)

First release of Stockroom Inventory: 12 inventory tools, 4 widgets, the weekly-reorder-review skill and company playbook, per-user rate limits in a Durable Object, audit log, confirmation before cancelling a purchase order. Migrations 0001 to 0004. To undo: roll the Worker back (RELEASE.md); migrations are not undone.

- 12 Dec 2026: widget `ui://` addresses now end in `.v2.html`, so a host that kept an older copy of a widget fetches the current one. Reason: in ChatGPT the dashboard "Closest to running out" table showed no unit column, while the served widget, the tool data and Claude all show it. That a cached old widget is the cause is NOT confirmed; this change is a precaution and the ChatGPT retest decides.
- 12 Dec 2026: the stock list widget and text now say the stock value shown is for the matching products only (for example Rs 54,210 for the 8 low-stock items, while the dashboard's Rs 532,015 is the whole stock).
