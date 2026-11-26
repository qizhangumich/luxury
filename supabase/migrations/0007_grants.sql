-- Gulf Watch Vault — 0007 grants. The ONLY place privileges are granted, so the
-- whole trust model (spec §5 table) can be reviewed in one screen. Anything not
-- granted here is denied. tests/security/privileges.test.ts asserts the effective
-- privileges of every role against this intent.

-- Default deny on every function in every schema we own.
do $$
declare s text;
begin
  foreach s in array array['public_catalog','catalog_staging','operations','pdz_customer','pdz_commercial',
    'security','seo','api_public','api_customer','ai_gateway','api_messaging','api_admin','api_crm',
    'api_inventory','api_pricing','api_privacy','api_seo','api_import'] loop
    execute format('revoke all on all functions in schema %I from public', s);
    execute format('revoke all on all tables in schema %I from public', s);
  end loop;
  -- Supabase API roles must never see these schemas (PostgREST exposure, spec §5)
  foreach s in array array['anon','authenticated','service_role'] loop
    if exists (select 1 from pg_roles where rolname = s) then
      execute format('revoke all on schema public_catalog, catalog_staging, operations, pdz_customer, pdz_commercial,
        security, seo, api_public, api_customer, ai_gateway, api_messaging, api_admin, api_crm, api_inventory,
        api_pricing, api_privacy, api_seo, api_import from %I', s);
    end if;
  end loop;
end $$;

-- Public/Product Zone: approved columns only (item_id is deliberately excluded).
grant usage on schema public_catalog to gw_web, gw_customer, gw_ai, gw_seo;
grant select (public_watch_id, slug, brand, collection, collection_confidence, reference, title_en, title_ar,
              description_en, description_ar, specs, evidence_tier, evidence_summary_en, evidence_summary_ar,
              image_key, is_available, published_at, updated_at)
  on public_catalog.watches_public to gw_web, gw_customer, gw_ai, gw_seo;
grant select on public_catalog.offers_public to gw_web, gw_customer, gw_ai, gw_seo;

-- Function surfaces, one role (or a small set) per schema.
grant usage on schema api_public to gw_web, gw_customer, gw_ai, gw_seo;
grant execute on all functions in schema api_public to gw_web, gw_customer, gw_ai, gw_seo;

grant usage on schema api_customer to gw_customer;
grant execute on all functions in schema api_customer to gw_customer;

grant usage on schema ai_gateway to gw_ai;
grant execute on function
  ai_gateway.list_public_watches(jsonb),
  ai_gateway.get_public_watch_details(text),
  ai_gateway.get_approved_offer(text),
  ai_gateway.join_daily_drop(bytea, uuid),
  ai_gateway.get_my_reservation_status(bytea, uuid),
  ai_gateway.create_customer_inquiry(bytea, text, text),
  ai_gateway.request_human_handoff(bytea, text, text, text),
  ai_gateway.send_customer_message(bytea, text),
  ai_gateway.deny(bytea, text, text)
to gw_ai;

grant usage on schema api_messaging to gw_messaging;
grant execute on all functions in schema api_messaging to gw_messaging;

grant usage on schema api_admin to gw_admin_auth;
grant execute on all functions in schema api_admin to gw_admin_auth;

grant usage on schema api_crm to gw_crm;
grant execute on all functions in schema api_crm to gw_crm;

grant usage on schema api_inventory to gw_inventory;
grant execute on all functions in schema api_inventory to gw_inventory;

grant usage on schema api_pricing to gw_pricing;
grant execute on all functions in schema api_pricing to gw_pricing;

grant usage on schema api_privacy to gw_privacy;
grant execute on all functions in schema api_privacy to gw_privacy;

grant usage on schema api_seo to gw_seo;
grant execute on function api_seo.published_catalog(), api_seo.metrics(int),
  api_seo.propose_draft(text, text, text, text, jsonb) to gw_seo;
-- review/list need an seo_editor admin session -> served via the admin back office
grant usage on schema api_seo to gw_admin_auth;
grant execute on function api_seo.list_drafts(bytea), api_seo.review_draft(bytea, uuid, boolean) to gw_admin_auth;

grant usage on schema api_import to gw_import;
grant execute on all functions in schema api_import to gw_import;

-- Audit verification for the security reviewer tooling
grant usage on schema security to gw_auditor;
grant execute on function security.verify_audit_chain() to gw_auditor;
grant select on security.access_audit, security.security_events to gw_auditor;
create policy auditor_read_audit on security.access_audit for select to gw_auditor using (true);
create policy auditor_read_events on security.security_events for select to gw_auditor using (true);
