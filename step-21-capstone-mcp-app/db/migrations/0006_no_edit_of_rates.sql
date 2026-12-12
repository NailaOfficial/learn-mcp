-- 0006: the server can no longer change a product's rate or any supplier detail.
--
-- Why: the client (a building-material shop) wants rates and supplier details changed by the owner only, and no tool changes
-- them. The connector role still had UPDATE on products and suppliers from 0002, which nothing uses. Taking it away means the
-- rule is held by the database as well as by the absence of a tool: a bug, or a tool added by mistake, can't edit a rate through
-- this role. The owner's own connection (the seed and the migrations) is not affected, so products are still loaded and changed there.
--
-- One column keeps UPDATE on purpose: products.active. Recording stock locks the product row (SELECT ... FOR UPDATE, so two sales at the
-- same moment can't both take the last units), and Postgres only allows a row lock to a role that has UPDATE on at least one column.
-- `active` is not a rate and no tool writes it. purchase_orders and po_lines keep UPDATE (status changes, draft lines), and
-- stock_movements stays append only.
REVOKE UPDATE ON products, suppliers FROM mcp_connector;
GRANT UPDATE (active) ON products TO mcp_connector;
