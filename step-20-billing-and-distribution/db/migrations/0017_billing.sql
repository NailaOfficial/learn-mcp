-- 0017: plans, each company's plan, Stripe events, and the lookup a webhook needs (step 20).
--
-- Billing belongs to Stockroom, not to a customer's business data, so the Worker always reads and
-- writes these tables in the SHARED database (even for a company with a dedicated one). The
-- migration still runs everywhere, like every migration, so all databases have the same schema.
--
-- plans            the three plans and their monthly limits. Not company data: every company may read all rows.
-- company_billing  one row per company that has ever bought: its plan, its Stripe ids, and the time of the
--                  last Stripe event applied (so an older event can never undo a newer one). Forced RLS.
-- stripe_events    one row per Stripe event already handled (its ID is the primary key, so an event delivered
--                  twice changes nothing the second time). Forced RLS.
-- billing_refs     "this Checkout session / this subscription belongs to that company". A webhook arrives with
--                  no signed-in user, so forced RLS would hide every row from it. Instead of switching RLS off
--                  for a whole table, this table has NO privileges for the connector at all, and two narrow
--                  SECURITY DEFINER functions are the only way in and out (see below).

CREATE TABLE plans (
  code            text    PRIMARY KEY CHECK (code IN ('free', 'team', 'business')),
  name            text    NOT NULL,
  monthly_units   integer NOT NULL CHECK (monthly_units > 0),
  price_usd_cents integer NOT NULL CHECK (price_usd_cents >= 0),
  -- Reports and bulk imports run in the background, long after the call that started them (steps 12 to 14). Paid plans only.
  background_jobs boolean NOT NULL,
  -- Stripe price lookup key (set when the price is created in test mode, npm run stripe:setup). NULL for free.
  lookup_key      text    UNIQUE,
  CHECK ((code = 'free') = (lookup_key IS NULL))
);

INSERT INTO plans (code, name, monthly_units, price_usd_cents, background_jobs, lookup_key) VALUES
  ('free',     'Free',     150,   0,    false, NULL),
  ('team',     'Team',     3000,  1900, true,  'stockroom_team_monthly'),
  ('business', 'Business', 30000, 7900, true,  'stockroom_business_monthly');

CREATE TABLE company_billing (
  org_id                 text        PRIMARY KEY CHECK (org_id <> ''),
  plan_code              text        NOT NULL DEFAULT 'free' REFERENCES plans (code),
  status                 text        NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'active', 'past_due', 'canceled')),
  stripe_customer_id     text,
  stripe_subscription_id text,
  -- Stripe's own timestamp of the newest event applied. An event with an older "created" is ignored.
  changed_at             timestamptz NOT NULL DEFAULT 'epoch',
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stripe_events (
  event_id     text        PRIMARY KEY CHECK (event_id <> ''),
  org_id       text        NOT NULL CHECK (org_id <> ''),
  type         text        NOT NULL,
  created_at   timestamptz NOT NULL,
  outcome      text        NOT NULL CHECK (outcome IN ('applied', 'ignored_old', 'ignored_type')),
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX stripe_events_by_company ON stripe_events (org_id, created_at DESC);

COMMENT ON TABLE plans IS 'The three plans and their monthly limits (step 20).';
COMMENT ON TABLE company_billing IS 'Each company''s plan and Stripe ids. Written only by the Stripe webhook after a verified event.';
COMMENT ON TABLE stripe_events IS 'Stripe events already handled, by event ID, so a repeat changes nothing.';

GRANT SELECT ON plans TO mcp_connector;
GRANT SELECT, INSERT, UPDATE ON company_billing TO mcp_connector;
GRANT SELECT, INSERT ON stripe_events TO mcp_connector;
REVOKE TRUNCATE ON plans, company_billing, stripe_events FROM PUBLIC, mcp_connector, CURRENT_USER;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.company_billing', 'public.stripe_events'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s TO mcp_connector, CURRENT_USER '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- the narrow door for the webhook

CREATE TABLE billing_refs (
  ref        text        PRIMARY KEY CHECK (ref <> ''),
  kind       text        NOT NULL CHECK (kind IN ('checkout', 'subscription')),
  org_id     text        NOT NULL CHECK (org_id <> ''),
  plan_code  text        REFERENCES plans (code),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- No grants to the connector, no RLS: nobody but the owner and the two functions below can touch it.
REVOKE ALL ON billing_refs FROM PUBLIC, mcp_connector;
REVOKE TRUNCATE ON billing_refs FROM CURRENT_USER;
COMMENT ON TABLE billing_refs IS 'Which company a Stripe Checkout session or subscription belongs to. Reached only through billing_register_ref and billing_company_for_ref.';

-- Records a ref for the company the CURRENT transaction is set to (the signed-in company, or the company a
-- webhook just found). It cannot register a ref for any other company: the company is read from the
-- transaction, never passed in. A ref that already exists is left as it is (it can never be moved to another company).
CREATE FUNCTION billing_register_ref(p_ref text, p_kind text, p_plan text, p_user text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org text := current_setting('app.tenant_id', true);
BEGIN
  IF v_org IS NULL OR v_org = '' THEN
    RAISE EXCEPTION 'billing_register_ref needs a company set for this transaction';
  END IF;
  INSERT INTO billing_refs (ref, kind, org_id, plan_code, created_by) VALUES (p_ref, p_kind, v_org, p_plan, p_user)
  ON CONFLICT (ref) DO NOTHING;
END
$$;

-- The ONE lookup a webhook may do: from a Checkout session ID or a subscription ID to the company (and the
-- plan that session was bought for). It returns at most one row and nothing else.
CREATE FUNCTION billing_company_for_ref(p_ref text) RETURNS TABLE (org_id text, plan_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.org_id, r.plan_code FROM billing_refs r WHERE r.ref = p_ref LIMIT 1
$$;

REVOKE ALL ON FUNCTION billing_register_ref(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing_company_for_ref(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_register_ref(text, text, text, text) TO mcp_connector;
GRANT EXECUTE ON FUNCTION billing_company_for_ref(text) TO mcp_connector;
