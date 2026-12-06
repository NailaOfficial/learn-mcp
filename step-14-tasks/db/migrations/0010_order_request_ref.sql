-- 0010: a request reference on orders (step 11, Durable Objects).
--
-- A draft order is kept in a Durable Object and turned into a real order by
-- submit_draft. If the Worker stops after the order is saved but before the
-- draft is cleared, the user (or the model) will try again. Each draft has an
-- ID, and the order carries it here, so the retry finds the order that already
-- exists instead of creating a second one. The pair (org_id, request_ref) is
-- unique, so even two submits at the very same moment can create only one.
-- Orders made without a draft leave it empty (NULL).
ALTER TABLE orders ADD COLUMN request_ref text CHECK (request_ref IS NULL OR (request_ref <> '' AND length(request_ref) <= 80));

CREATE UNIQUE INDEX orders_request_ref_key ON orders (org_id, request_ref) WHERE request_ref IS NOT NULL;

COMMENT ON COLUMN orders.request_ref IS 'The draft ID that created this order (submit_draft). Makes a retried submit safe: one draft, one order.';
