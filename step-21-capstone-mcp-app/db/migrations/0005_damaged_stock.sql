-- 0005: broken or spoiled goods get their own reason ("damaged").
--
-- Why: the client (a building-material shop) wants broken stock (cracked pipes, torn cement bags) recorded
-- apart from a stock-count correction, so the owner can see how much is lost and the staff can see it too.
--
-- A damaged movement takes stock out, exactly like a sale, so it must be negative. The three checks that
-- mention `reason` are dropped and added again with names, because the old ones were unnamed.
-- Movements stay append only (no UPDATE, no DELETE for the connector role), so a damaged record can't be edited away.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.stock_movements'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%reason%'
  LOOP
    EXECUTE format('ALTER TABLE public.stock_movements DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE stock_movements ADD CONSTRAINT movement_reason_known
  CHECK (reason IN ('receipt', 'sale', 'adjustment', 'return', 'damaged'));
-- A receipt adds stock; a sale or damaged goods take it away; a return and an adjustment can go either way as long as they follow the rules in the tool.
ALTER TABLE stock_movements ADD CONSTRAINT movement_sign_matches_reason
  CHECK ((reason = 'receipt' AND qty_change > 0) OR (reason IN ('sale', 'damaged') AND qty_change < 0) OR reason IN ('adjustment', 'return'));
-- A receipt belongs to a purchase order, and only a receipt does.
ALTER TABLE stock_movements ADD CONSTRAINT movement_receipt_has_po
  CHECK ((reason = 'receipt') = (po_id IS NOT NULL));
