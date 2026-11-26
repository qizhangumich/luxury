-- Gulf Watch Vault — 0006 back-office APIs: admin auth, CRM, inventory, pricing,
-- privacy, SEO, import. Every function validates an MFA admin session + role in
-- the database (security.require_admin) and audits privileged actions.

-- ================================================================ admin auth (gw_admin_auth)
create function api_admin.login_material(p_email text)
returns table (admin_id uuid, password_hash text, totp_secret_ct bytea, mfa_enrolled boolean, disabled boolean)
language sql security definer set search_path = '' as $$
  select u.admin_id, u.password_hash, u.totp_secret_ct, u.mfa_enrolled, u.disabled
  from security.admin_users u where lower(u.email) = lower(p_email);
$$;

create function api_admin.create_session(p_admin uuid, p_session_hash bytea, p_aal text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_aal <> 'mfa' then raise exception 'mfa required' using errcode = '28000'; end if;
  insert into security.admin_sessions (session_hash, admin_id, aal, expires_at)
  values (p_session_hash, p_admin, p_aal, now() + interval '8 hours');
  perform security.audit('admin', p_admin::text, 'login', null, null, 'backoffice', 'allowed');
end $$;

create function api_admin.record_failed_login(p_email_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform security.audit('admin', null, 'login', null, null, 'backoffice', 'denied');
  perform security.raise_event('failed_login', 'low', '{}'::jsonb);
  return security.hit_rate_limit('login:' || p_email_hash, 10, 900);
end $$;

create function api_admin.login_allowed(p_email_hash text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select hits from security.rate_limits
    where bucket = 'login:' || p_email_hash
      and window_start = to_timestamp(floor(extract(epoch from now()) / 900) * 900)), 0) < 10;
$$;

-- Denials raised inside a function roll back that function's own audit rows, so the
-- application records every denied back-office call here, in a separate transaction.
create function api_admin.record_denied(p_session bytea, p_operation text, p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select admin_id into v from security.admin_sessions where session_hash = p_session;
  perform security.audit('admin', coalesce(v::text, 'unknown'), left(coalesce(p_operation, 'unknown'), 80), null, null, null,
                         'denied', jsonb_build_object('code', left(p_code, 10)));
  perform security.raise_event(case when p_code = '28000' then 'admin_session_invalid' else 'admin_denied' end,
                               case when p_code = '42501' then 'medium' else 'low' end,
                               jsonb_build_object('op', left(coalesce(p_operation, ''), 80)));
end $$;

create function api_admin.reauth_material(p_session bytea)
returns table (password_hash text, totp_secret_ct bytea)
language sql security definer set search_path = '' as $$
  select u.password_hash, u.totp_secret_ct
  from security.admin_sessions s join security.admin_users u using (admin_id)
  where s.session_hash = p_session and not s.revoked and s.expires_at > now() and s.aal = 'mfa' and not u.disabled;
$$;

create function api_admin.reauthenticate(p_session bytea) returns void
language sql security definer set search_path = '' as $$
  update security.admin_sessions set reauth_at = now() where session_hash = p_session and not revoked;
$$;

create function api_admin.end_session(p_session bytea) returns void
language sql security definer set search_path = '' as $$
  update security.admin_sessions set revoked = true where session_hash = p_session;
$$;

create function api_admin.whoami(p_session bytea)
returns table (admin_id uuid, display_name text, roles text[], reauth_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select u.admin_id, u.display_name, u.roles, s.reauth_at
  from security.admin_sessions s join security.admin_users u using (admin_id)
  where s.session_hash = p_session and not s.revoked and s.expires_at > now() and s.aal = 'mfa' and not u.disabled;
$$;

create function api_admin.security_overview(p_session bytea)
returns table (kind text, severity text, last_24h bigint, last_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform security.require_admin(p_session, array['security_reviewer']);
  return query select e.kind, e.severity, count(*), max(e.at) from security.security_events e
    where e.at > now() - interval '7 days' group by e.kind, e.severity order by max(e.at) desc;
end $$;

create function api_admin.audit_tail(p_session bytea, p_limit int)
returns table (at timestamptz, actor_type text, actor_id text, action text, target_type text, outcome text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := security.require_admin(p_session, array['security_reviewer']);
begin
  perform security.audit('admin', v::text, 'read_audit_log', null, null, 'security_review', 'allowed');
  return query select a.at, a.actor_type, a.actor_id, a.action, a.target_type, a.outcome
    from security.access_audit a order by a.audit_id desc limit least(p_limit, 200);
end $$;

-- ================================================================ CRM (gw_crm)
-- Masked by default (spec §5): last 4 digits + language + region only.
create function api_crm.my_cases(p_session bytea)
returns table (case_id uuid, kind text, reason_code text, summary_redacted text, public_watch_id text,
               reservation_id uuid, reservation_status text, status text, assigned_to_me boolean,
               phone_masked text, language text, region text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := security.require_admin(p_session, array['sales_rep','sales_lead']);
        v_lead boolean := security.admin_has_role(v, 'sales_lead');
begin
  return query select c.case_id, c.kind, c.reason_code, c.summary_redacted, c.public_watch_id, c.reservation_id,
    r.status, c.status, c.assigned_admin_id = v,
    case when c.assigned_admin_id = v or v_lead then '•••• ' || cm.phone_last4 else '••••' end,
    ci.preferred_language, ci.region, c.created_at
  from operations.crm_cases c
  join pdz_customer.customer_identity ci on ci.customer_id = c.customer_id
  left join pdz_customer.contact_methods cm on cm.customer_id = c.customer_id
  left join operations.reservations r on r.reservation_id = c.reservation_id
  where c.status <> 'closed' and (c.assigned_admin_id = v or c.assigned_admin_id is null or v_lead)
  order by c.created_at desc limit 100;
end $$;

create function api_crm.claim_case(p_session bytea, p_case_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['sales_rep','sales_lead']);
begin
  update operations.crm_cases set assigned_admin_id = v, status = 'assigned', updated_at = now()
  where case_id = p_case_id and (assigned_admin_id is null or security.admin_has_role(v, 'sales_lead'));
  if not found then raise exception 'case unavailable' using errcode = 'P0002'; end if;
  perform security.audit('admin', v::text, 'crm_claim_case', 'crm_case', p_case_id::text, 'sales', 'allowed');
end $$;

create function api_crm.close_case(p_session bytea, p_case_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['sales_rep','sales_lead']);
begin
  update operations.crm_cases set status = 'closed', updated_at = now()
  where case_id = p_case_id and (assigned_admin_id = v or security.admin_has_role(v, 'sales_lead'));
  perform security.audit('admin', v::text, 'crm_close_case', 'crm_case', p_case_id::text, 'sales', 'allowed');
end $$;

-- Full contact reveal: assigned case only, fresh re-authentication (<=10 min),
-- explicit purpose, audited. Returns ciphertext; the CRM server decrypts.
create function api_crm.reveal_contact(p_session bytea, p_case_id uuid, p_purpose text)
returns table (name_ct bytea, phone_ct bytea)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := security.require_admin(p_session, array['sales_rep','sales_lead'], 10); v_customer uuid;
begin
  if coalesce(length(trim(p_purpose)), 0) < 5 then raise exception 'purpose required' using errcode = '22023'; end if;
  select c.customer_id into v_customer from operations.crm_cases c
  where c.case_id = p_case_id and c.assigned_admin_id = v and c.status <> 'closed';
  if v_customer is null then
    -- return empty (not raise) so the denial audit row commits
    perform security.audit('admin', v::text, 'reveal_contact', 'crm_case', p_case_id::text, left(p_purpose, 200), 'denied');
    perform security.raise_event('reveal_denied', 'medium', jsonb_build_object('admin', v));
    return;
  end if;
  perform security.audit('admin', v::text, 'reveal_contact', 'customer', v_customer::text, left(p_purpose, 200), 'allowed');
  if (select count(*) from security.access_audit where actor_id = v::text and action = 'reveal_contact'
        and outcome = 'allowed' and at > now() - interval '1 hour') > 20 then
    perform security.raise_event('bulk_reveal', 'high', jsonb_build_object('admin', v));
  end if;
  return query select ci.name_ct, cm.phone_ct from pdz_customer.customer_identity ci
    join pdz_customer.contact_methods cm using (customer_id) where ci.customer_id = v_customer;
end $$;

-- Quotation: sales sees the approved customer price only; the floor check is a boolean.
create function api_crm.issue_quote(p_session bytea, p_reservation_id uuid, p_price_aed numeric, p_valid_hours int)
returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['sales_rep','sales_lead']); v_r operations.reservations;
        v_offer numeric;
begin
  select r.* into v_r from operations.reservations r join operations.crm_cases c on c.reservation_id = r.reservation_id
  where r.reservation_id = p_reservation_id and c.assigned_admin_id = v limit 1;
  if v_r.reservation_id is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if v_r.status not in ('held','quoted') then raise exception 'reservation not quotable' using errcode = '22023'; end if;
  select o.price into v_offer from operations.daily_drops d join public_catalog.offers_public o using (offer_id)
  where d.drop_id = v_r.drop_id;
  if p_price_aed < coalesce(v_offer, p_price_aed) or not pdz_commercial.offer_meets_floor(v_r.item_id, p_price_aed) then
    perform security.audit('admin', v::text, 'issue_quote', 'reservation', p_reservation_id::text, 'sales', 'denied',
                           jsonb_build_object('reason', 'below_approved_price'));
    raise exception 'price below approved offer; escalate to pricing' using errcode = '42501';
  end if;
  update operations.reservations set status = 'quoted', quoted_price_aed = p_price_aed,
    quote_expires_at = now() + make_interval(hours => least(greatest(p_valid_hours, 1), 72)), updated_at = now()
  where reservation_id = p_reservation_id;
  update operations.inventory_locks set expires_at = now() + make_interval(hours => least(greatest(p_valid_hours, 1), 72))
  where lock_id = v_r.lock_id and status = 'held';
  perform security.audit('admin', v::text, 'issue_quote', 'reservation', p_reservation_id::text, 'sales', 'allowed');
end $$;

-- Human-confirmed sale (spec §10): payment confirmation moves stock to SOLD.
create function api_crm.confirm_payment(p_session bytea, p_reservation_id uuid, p_payment_reference_ct bytea)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['sales_lead','finance_manager'], 10);
        v_r operations.reservations; v_order uuid;
begin
  select * into v_r from operations.reservations where reservation_id = p_reservation_id for update;
  if v_r.reservation_id is null or v_r.status not in ('quoted','payment_pending') then
    raise exception 'reservation not payable' using errcode = '22023';
  end if;
  update operations.inventory_locks set status = 'converted' where lock_id = v_r.lock_id and status = 'held';
  if not found then raise exception 'hold no longer valid' using errcode = '22023'; end if;
  update operations.reservations set status = 'paid', updated_at = now() where reservation_id = p_reservation_id;
  update operations.inventory_items set status = 'sold', updated_at = now() where item_id = v_r.item_id;
  update operations.drop_entries e set status = 'won' from operations.inventory_locks l where l.lock_id = v_r.lock_id and e.entry_id = l.entry_id;
  update operations.daily_drops set status = 'sold' where drop_id = v_r.drop_id;
  update public_catalog.watches_public set is_available = false, updated_at = now() where item_id = v_r.item_id;
  update public_catalog.offers_public set status = 'sold' where public_watch_id = v_r.public_watch_id and status = 'approved';
  insert into operations.order_status (reservation_id, status) values (p_reservation_id, 'paid') returning order_id into v_order;
  insert into pdz_customer.customer_order_links (order_id, customer_id, payment_reference_ct)
  values (v_order, v_r.customer_id, p_payment_reference_ct);
  perform security.audit('admin', v::text, 'confirm_payment', 'order', v_order::text, 'sale', 'allowed');
  return v_order;
end $$;

create function api_crm.update_order_status(p_session bytea, p_order_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['sales_lead','inventory_manager']);
begin
  update operations.order_status set status = p_status, updated_at = now() where order_id = p_order_id;
  perform security.audit('admin', v::text, 'order_status', 'order', p_order_id::text, 'fulfilment', 'allowed',
                         jsonb_build_object('status', p_status));
end $$;

-- ================================================================ inventory (gw_inventory)
create function api_inventory.list_drafts(p_session bytea, p_search text, p_limit int, p_offset int)
returns table (item_id uuid, reference text, collection_en text, collection_confidence text, specs jsonb,
               evidence_tier text, image_flags text[], image_qa text, check_merchandise boolean,
               check_authenticity boolean, check_available boolean, has_price_approval boolean,
               public_watch_id text, stock_status text, total bigint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform security.require_admin(p_session, array['inventory_manager','finance_manager']);
  return query select d.item_id, d.reference, d.collection_en, d.collection_confidence, d.specs, d.evidence_tier,
    d.image_flags, d.image_qa, d.check_merchandise, d.check_authenticity, d.check_available,
    exists (select 1 from pdz_commercial.approval_history a where a.item_id = d.item_id and a.status = 'approved'),
    w.public_watch_id, i.status, count(*) over ()
  from catalog_staging.watch_drafts d join operations.inventory_items i using (item_id)
  left join public_catalog.watches_public w using (item_id)
  where p_search is null or d.reference ilike '%' || p_search || '%' or d.collection_en ilike '%' || p_search || '%'
  order by d.reference limit least(coalesce(p_limit, 50), 200) offset greatest(coalesce(p_offset, 0), 0);
end $$;

create function api_inventory.update_checks(p_session bytea, p_item uuid, p_merch boolean, p_auth boolean,
  p_available boolean, p_image_qa text, p_notes text) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['inventory_manager']);
begin
  update catalog_staging.watch_drafts set
    check_merchandise = coalesce(p_merch, check_merchandise),
    check_authenticity = coalesce(p_auth, check_authenticity),
    check_available = coalesce(p_available, check_available),
    image_qa = coalesce(p_image_qa, image_qa),
    reviewer_notes = coalesce(p_notes, reviewer_notes), updated_by = v, updated_at = now()
  where item_id = p_item;
  perform security.audit('admin', v::text, 'inventory_checks', 'item', p_item::text, 'publication_review', 'allowed',
    jsonb_build_object('merch', p_merch, 'auth', p_auth, 'available', p_available, 'image_qa', p_image_qa));
end $$;

-- Publication gate (spec §1): merchandise, authenticity evidence, pricing, imagery, availability.
create function api_inventory.publish(p_session bytea, p_item uuid, p_title_en text, p_title_ar text,
  p_description_en text, p_description_ar text, p_evidence_summary_ar text) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['inventory_manager']);
        d catalog_staging.watch_drafts; a pdz_commercial.approval_history; v_id text; v_key text; v_slug text;
begin
  select * into d from catalog_staging.watch_drafts where item_id = p_item;
  select * into a from pdz_commercial.approval_history where item_id = p_item and status = 'approved';
  if d.item_id is null then raise exception 'unknown item' using errcode = 'P0002'; end if;
  if not (d.check_merchandise and d.check_authenticity and d.check_available) then
    raise exception 'publication checks incomplete' using errcode = '22023';
  end if;
  if d.image_qa <> 'approved' then raise exception 'image QA not approved' using errcode = '22023'; end if;
  if a.approval_id is null or not a.floor_ok then raise exception 'no approved pricing' using errcode = '22023'; end if;
  if (select status from operations.inventory_items where item_id = p_item) <> 'in_stock' then
    raise exception 'item not available' using errcode = '22023';
  end if;
  if exists (select 1 from public_catalog.watches_public where item_id = p_item) then
    raise exception 'already published' using errcode = '23505';
  end if;
  v_id := 'gw' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  v_key := replace(gen_random_uuid()::text, '-', '');
  v_slug := trim(both '-' from regexp_replace(lower(coalesce(d.collection_en, 'franck-muller') || '-' || d.reference),
            '[^a-z0-9]+', '-', 'g')) || '-' || substr(v_id, 3, 6);
  insert into catalog_staging.media_keys (image_key, item_id) values (v_key, p_item)
    on conflict (item_id) do update set image_key = excluded.image_key;
  insert into public_catalog.watches_public (public_watch_id, slug, item_id, collection, collection_confidence, reference,
    title_en, title_ar, description_en, description_ar, specs, evidence_tier, evidence_summary_en, evidence_summary_ar, image_key)
  values (v_id, v_slug, p_item, d.collection_en, d.collection_confidence, d.reference, p_title_en, p_title_ar,
    p_description_en, p_description_ar, d.specs, d.evidence_tier, coalesce(d.evidence_summary_en, ''),
    coalesce(p_evidence_summary_ar, ''), v_key);
  insert into public_catalog.offers_public (public_watch_id, kind, price, reference_price, reference_currency,
    reference_price_aed, reference_evidence_url, reference_evidence_label, terms_en, terms_ar)
  values (v_id, 'daily_drop', a.offer_price_aed, a.reference_price, a.reference_currency, a.reference_price_aed,
    a.evidence_url, a.evidence_label,
    'Single physical piece. Price excludes import duties/VAT where applicable. A representative confirms final terms and payment before sale. Ships from Hong Kong; estimated ~7 days, subject to logistics and customs.',
    'قطعة واحدة فعلية. السعر لا يشمل الرسوم الجمركية/ضريبة القيمة المضافة حيثما تنطبق. يؤكد ممثلنا الشروط النهائية والدفع قبل البيع. الشحن من هونغ كونغ؛ المدة التقديرية نحو 7 أيام، حسب الخدمات اللوجستية والجمارك.');
  perform security.audit('admin', v::text, 'publish_watch', 'public_watch', v_id, 'publication', 'allowed');
  return v_id;
end $$;

create function api_inventory.unpublish(p_session bytea, p_public_watch_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['inventory_manager']);
begin
  if exists (select 1 from operations.daily_drops where public_watch_id = p_public_watch_id and status in ('scheduled','sold')) then
    raise exception 'watch is part of a drop; cancel it first' using errcode = '22023';
  end if;
  delete from seo.draft_queue where public_watch_id = p_public_watch_id;
  delete from public_catalog.watches_public where public_watch_id = p_public_watch_id;
  perform security.audit('admin', v::text, 'unpublish_watch', 'public_watch', p_public_watch_id, 'publication', 'allowed');
end $$;

create function api_inventory.schedule_drop(p_session bytea, p_public_watch_id text, p_date date, p_hold_minutes int)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['inventory_manager']);
        w public_catalog.watches_public; o public_catalog.offers_public; v_drop uuid; v_open timestamptz;
begin
  select * into w from public_catalog.watches_public where public_watch_id = p_public_watch_id and is_available;
  select * into o from public_catalog.offers_public where public_watch_id = p_public_watch_id and kind = 'daily_drop' and status = 'approved';
  if w.public_watch_id is null or o.offer_id is null then raise exception 'watch/offer not eligible' using errcode = '22023'; end if;
  if not pdz_commercial.offer_meets_floor(w.item_id, o.price) then raise exception 'offer fails floor check' using errcode = '22023'; end if;
  v_open := (p_date + time '20:00') at time zone 'Asia/Dubai';
  if v_open <= now() then raise exception 'drop must be scheduled in the future' using errcode = '22023'; end if;
  insert into operations.daily_drops (drop_date, public_watch_id, item_id, offer_id, opens_at, closes_at, hold_minutes, approved_by)
  values (p_date, p_public_watch_id, w.item_id, o.offer_id, v_open, v_open + interval '24 hours',
          coalesce(p_hold_minutes, 30), v)
  returning drop_id into v_drop;
  perform security.audit('admin', v::text, 'schedule_drop', 'drop', v_drop::text, 'daily_drop', 'allowed');
  return v_drop;
end $$;

create function api_inventory.cancel_drop(p_session bytea, p_drop_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['inventory_manager']);
begin
  if exists (select 1 from operations.inventory_locks where drop_id = p_drop_id and status in ('held','converted')) then
    raise exception 'drop has an active hold or sale' using errcode = '22023';
  end if;
  update operations.daily_drops set status = 'cancelled' where drop_id = p_drop_id and status = 'scheduled';
  perform security.audit('admin', v::text, 'cancel_drop', 'drop', p_drop_id::text, 'daily_drop', 'allowed');
end $$;

create function api_inventory.list_drops(p_session bytea)
returns table (drop_id uuid, drop_date date, public_watch_id text, reference text, opens_at timestamptz,
               state text, entries bigint, waitlisted bigint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform security.require_admin(p_session, array['inventory_manager','sales_lead']);
  return query select d.drop_id, d.drop_date, d.public_watch_id, w.reference, d.opens_at, operations.drop_public_state(d),
    (select count(*) from operations.drop_entries e where e.drop_id = d.drop_id),
    (select count(*) from operations.drop_entries e where e.drop_id = d.drop_id and e.status = 'waitlisted')
  from operations.daily_drops d join public_catalog.watches_public w using (public_watch_id)
  order by d.drop_date desc limit 60;
end $$;

-- ================================================================ pricing (gw_pricing)
create function api_pricing.cost_view(p_session bytea, p_item uuid)
returns table (inventory_no int, model_ref text, source_retail_hkd numeric, cost_hkd numeric, cost_aed numeric)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := security.require_admin(p_session, array['finance_manager'], 30);
begin
  perform security.audit('admin', v::text, 'view_cost', 'item', p_item::text, 'pricing', 'allowed');
  return query select wi.inventory_no, wi.model_ref, wi.source_retail_hkd, pc.cost_hkd,
    round(pc.cost_hkd * (select aed_per_unit from pdz_commercial.fx_rates where currency = 'HKD'), 2)
  from pdz_commercial.watch_internal wi left join pdz_commercial.purchase_costs pc using (item_id)
  where wi.item_id = p_item;
end $$;

-- Approve a VERIFIED reference retail price with evidence; offer = drop_ratio x reference.
-- If the offer would breach the floor, the approval is recorded as rejected and the
-- watch is simply not eligible (spec §1: skip rather than create a false offer).
create function api_pricing.approve_reference_price(p_session bytea, p_item uuid, p_reference_price numeric,
  p_currency text, p_evidence_url text, p_evidence_label text, p_note text)
returns table (status text, offer_price_aed numeric)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := security.require_admin(p_session, array['finance_manager'], 30);
        v_rate numeric; v_ratio numeric; v_ref_aed numeric; v_offer numeric; v_ok boolean; v_status text;
begin
  select aed_per_unit into v_rate from pdz_commercial.fx_rates where currency = upper(p_currency);
  if v_rate is null then raise exception 'unsupported currency' using errcode = '22023'; end if;
  if p_evidence_url !~ '^https://' or coalesce(length(p_evidence_label), 0) < 5 then
    raise exception 'verifiable evidence required' using errcode = '22023';
  end if;
  select value into v_ratio from pdz_commercial.price_rules where rule_key = 'drop_ratio';
  v_ref_aed := round(p_reference_price * v_rate, 2);
  v_offer := round(v_ref_aed * v_ratio, 0);
  v_ok := pdz_commercial.offer_meets_floor(p_item, v_offer);
  v_status := case when v_ok then 'approved' else 'rejected_below_floor' end;
  update pdz_commercial.approval_history set status = 'revoked' where item_id = p_item and status = 'approved';
  insert into pdz_commercial.approval_history (item_id, reference_price, reference_currency, reference_price_aed,
    evidence_url, evidence_label, offer_price_aed, floor_ok, status, approved_by, note)
  values (p_item, p_reference_price, upper(p_currency), v_ref_aed, p_evidence_url, p_evidence_label, v_offer, v_ok,
          v_status, v, p_note);
  perform security.audit('admin', v::text, 'price_approval', 'item', p_item::text, 'pricing', 'allowed',
                         jsonb_build_object('status', v_status));
  return query select v_status, case when v_ok then v_offer end;
end $$;

-- ================================================================ privacy (gw_privacy)
create function api_privacy.find_customer(p_session bytea, p_phone_lookup bytea, p_purpose text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['privacy_admin'], 10); v_c uuid;
begin
  select customer_id into v_c from pdz_customer.contact_methods where phone_lookup = p_phone_lookup;
  perform security.audit('admin', v::text, 'privacy_lookup', 'customer', coalesce(v_c::text, 'none'), left(p_purpose, 200),
                         case when v_c is null then 'error' else 'allowed' end);
  return v_c;
end $$;

create function api_privacy.export_customer(p_session bytea, p_customer uuid, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['privacy_admin'], 10); v_out jsonb;
begin
  if not exists (select 1 from security.privacy_requests where request_id = p_request_id and customer_id = p_customer
                 and kind = 'access' and status in ('open','in_progress')) then
    raise exception 'open access request required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'identity', (select jsonb_build_object('name_ct', encode(name_ct, 'base64'), 'language', preferred_language,
                   'region', region, 'created_at', created_at) from pdz_customer.customer_identity where customer_id = p_customer),
    'contact', (select jsonb_build_object('phone_ct', encode(phone_ct, 'base64'), 'verified_at', verified_at)
                from pdz_customer.contact_methods where customer_id = p_customer),
    'consents', (select coalesce(jsonb_agg(jsonb_build_object('purpose', purpose, 'granted', granted,
                   'at', recorded_at, 'source', source) order by recorded_at), '[]') from pdz_customer.consents where customer_id = p_customer),
    'reservations', (select coalesce(jsonb_agg(jsonb_build_object('id', reservation_id, 'watch', public_watch_id,
                   'status', status, 'at', created_at)), '[]') from operations.reservations where customer_id = p_customer),
    'messages', (select count(*) from pdz_customer.conversation_archive where customer_id = p_customer)
  ) into v_out;
  update security.privacy_requests set status = 'in_progress', handled_by = v where request_id = p_request_id;
  perform security.audit('admin', v::text, 'privacy_export', 'customer', p_customer::text, 'access_request', 'allowed',
                         jsonb_build_object('request', p_request_id));
  perform security.raise_event('pii_export', 'medium', jsonb_build_object('admin', v));
  return v_out;
end $$;

-- Erasure by crypto-shredding the vault fields; pseudonymous order records kept
-- where statutory retention applies (retention periods need local legal review).
create function api_privacy.erase_customer(p_session bytea, p_customer uuid, p_request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['privacy_admin'], 10);
begin
  if not exists (select 1 from security.privacy_requests where request_id = p_request_id and customer_id = p_customer
                 and kind = 'deletion' and status in ('open','in_progress')) then
    raise exception 'open deletion request required' using errcode = '42501';
  end if;
  update pdz_customer.customer_identity set name_ct = null, erased_at = now() where customer_id = p_customer;
  update pdz_customer.contact_methods set phone_ct = null, phone_lookup = null, phone_last4 = null where customer_id = p_customer;
  delete from pdz_customer.delivery_addresses where customer_id = p_customer
    and address_id not in (select delivery_address_id from pdz_customer.customer_order_links where delivery_address_id is not null);
  update pdz_customer.conversation_archive set body_ct = null where customer_id = p_customer;
  update operations.customer_sessions set revoked = true where customer_id = p_customer;
  update operations.customer_status set blocked = true where customer_id = p_customer;
  update operations.outbound_messages set status = 'suppressed', error_code = 'erased' where customer_id = p_customer and status = 'queued';
  insert into pdz_customer.consents (customer_id, purpose, granted, notice_version, source)
    values (p_customer, 'marketing_whatsapp', false, 'current', 'privacy_request');
  update security.privacy_requests set status = 'completed', handled_by = v where request_id = p_request_id;
  perform security.audit('admin', v::text, 'privacy_erasure', 'customer', p_customer::text, 'deletion_request', 'allowed');
end $$;

create function api_privacy.open_request(p_session bytea, p_customer uuid, p_kind text, p_via text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['privacy_admin']); v_id uuid;
begin
  insert into security.privacy_requests (customer_id, kind, received_via, handled_by)
  values (p_customer, p_kind, p_via, v) returning request_id into v_id;
  perform security.audit('admin', v::text, 'privacy_request_opened', 'privacy_request', v_id::text, p_kind, 'allowed');
  return v_id;
end $$;

-- ================================================================ SEO (gw_seo) — published + aggregated only
create function api_seo.published_catalog() returns table (
  public_watch_id text, slug text, collection text, reference text, title_en text, title_ar text,
  description_en text, description_ar text, specs jsonb, is_available boolean, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select public_watch_id, slug, collection, reference, title_en, title_ar, description_en, description_ar,
         specs, is_available, updated_at from public_catalog.watches_public;
$$;

create function api_seo.metrics(p_days int) returns table (day date, path text, event text, count bigint)
language sql stable security definer set search_path = '' as $$
  select day, path, event, count from seo.page_metrics
  where day > current_date - least(greatest(p_days, 1), 365) order by day desc, count desc;
$$;

create function api_seo.propose_draft(p_public_watch_id text, p_field text, p_proposed text, p_rationale text, p_validation jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_current text;
begin
  execute format('select %I from public_catalog.watches_public where public_watch_id = $1',
                 case p_field when 'title_en' then 'title_en' when 'title_ar' then 'title_ar'
                              when 'description_en' then 'description_en' when 'description_ar' then 'description_ar' end)
    into v_current using p_public_watch_id;
  insert into seo.draft_queue (public_watch_id, field, current_value, proposed_value, rationale, validation)
  values (p_public_watch_id, p_field, v_current, p_proposed, p_rationale, coalesce(p_validation, '{}'))
  returning draft_id into v_id;
  return v_id;
end $$;

create function api_seo.list_drafts(p_session bytea) returns table (
  draft_id uuid, public_watch_id text, field text, current_value text, proposed_value text, rationale text,
  validation jsonb, status text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform security.require_admin(p_session, array['seo_editor']);
  return query select d.draft_id, d.public_watch_id, d.field, d.current_value, d.proposed_value, d.rationale,
    d.validation, d.status, d.created_at from seo.draft_queue d order by d.created_at desc limit 200;
end $$;

-- Human review gate: AI drafts are never auto-published (spec §11).
create function api_seo.review_draft(p_session bytea, p_draft uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := security.require_admin(p_session, array['seo_editor']); d seo.draft_queue;
begin
  select * into d from seo.draft_queue where draft_id = p_draft and status = 'pending' for update;
  if d.draft_id is null then raise exception 'draft not pending' using errcode = 'P0002'; end if;
  if p_approve then
    if coalesce((d.validation->>'passed')::boolean, false) is not true then
      raise exception 'draft failed factual validation' using errcode = '22023';
    end if;
    execute format('update public_catalog.watches_public set %I = $1, updated_at = now() where public_watch_id = $2', d.field)
      using d.proposed_value, d.public_watch_id;
  end if;
  update seo.draft_queue set status = case when p_approve then 'approved' else 'rejected' end,
    reviewed_by = v, reviewed_at = now() where draft_id = p_draft;
  perform security.audit('admin', v::text, 'seo_review', 'seo_draft', p_draft::text, 'seo', 'allowed',
                         jsonb_build_object('approved', p_approve));
end $$;

-- ================================================================ import (gw_import)
create function api_import.upsert_item(p_inventory_no int, p_model_ref text, p_serial text, p_source_retail_hkd numeric,
  p_source_pdf_page int, p_image_sha256 text, p_provenance jsonb, p_evidence jsonb, p_purchase_discount numeric,
  p_collection_en text, p_collection_confidence text, p_specs jsonb, p_evidence_tier text, p_evidence_summary_en text,
  p_evidence_urls text[], p_image_flags text[], p_image_dir text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_item uuid;
begin
  select item_id into v_item from pdz_commercial.watch_internal where inventory_no = p_inventory_no;
  if v_item is null then
    insert into operations.inventory_items default values returning item_id into v_item;
    insert into pdz_commercial.watch_internal (item_id, inventory_no, model_ref, serial_no, source_retail_hkd,
      source_pdf_page, source_image_sha256, provenance, evidence)
    values (v_item, p_inventory_no, p_model_ref, p_serial, p_source_retail_hkd, p_source_pdf_page, p_image_sha256,
      p_provenance, p_evidence);
    insert into catalog_staging.watch_drafts (item_id, reference) values (v_item, p_model_ref);
  else
    update pdz_commercial.watch_internal set model_ref = p_model_ref, serial_no = p_serial,
      source_retail_hkd = p_source_retail_hkd, source_pdf_page = p_source_pdf_page,
      source_image_sha256 = p_image_sha256, provenance = p_provenance, evidence = p_evidence
    where item_id = v_item;
  end if;
  insert into pdz_commercial.purchase_costs (item_id, cost_hkd, basis)
  values (v_item, round(p_source_retail_hkd * p_purchase_discount, 2),
          'workbook purchase discount ' || p_purchase_discount || ' x supplier list price')
  on conflict (item_id) do update set cost_hkd = excluded.cost_hkd, basis = excluded.basis, recorded_at = now();
  update catalog_staging.watch_drafts set reference = p_model_ref, collection_en = p_collection_en,
    collection_confidence = p_collection_confidence, specs = p_specs, evidence_tier = p_evidence_tier,
    evidence_summary_en = p_evidence_summary_en, evidence_urls = p_evidence_urls, image_flags = p_image_flags,
    image_derivative_dir = p_image_dir,
    image_qa = case when image_qa = 'pending' and 'needs_real_world_photography' = any(p_image_flags)
                    then 'needs_photography' else image_qa end,
    updated_at = now()
  where item_id = v_item;
  return v_item;
end $$;

create function api_import.finish_run(p_rows int, p_source_hashes jsonb) returns void
language sql security definer set search_path = '' as $$
  select security.audit('service', 'import', 'inventory_import', 'inventory', null, 'import', 'allowed',
                        jsonb_build_object('rows', p_rows, 'sources', p_source_hashes));
$$;

-- ================================================================ additions: QA detail, maintenance
create function api_inventory.draft_detail(p_session bytea, p_item uuid)
returns table (item_id uuid, reference text, collection_en text, collection_confidence text, specs jsonb,
               evidence_tier text, evidence_summary_en text, evidence_urls text[], image_flags text[], image_qa text,
               image_derivative_dir text, check_merchandise boolean, check_authenticity boolean, check_available boolean,
               reviewer_notes text, approval_status text, offer_price_aed numeric, reference_price_aed numeric,
               evidence_label text, public_watch_id text, stock_status text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform security.require_admin(p_session, array['inventory_manager','finance_manager']);
  return query select d.item_id, d.reference, d.collection_en, d.collection_confidence, d.specs, d.evidence_tier,
    d.evidence_summary_en, d.evidence_urls, d.image_flags, d.image_qa, d.image_derivative_dir, d.check_merchandise,
    d.check_authenticity, d.check_available, d.reviewer_notes, a.status, a.offer_price_aed, a.reference_price_aed,
    a.evidence_label, w.public_watch_id, i.status
  from catalog_staging.watch_drafts d join operations.inventory_items i using (item_id)
  left join pdz_commercial.approval_history a on a.item_id = d.item_id and a.status = 'approved'
  left join public_catalog.watches_public w on w.item_id = d.item_id
  where d.item_id = p_item;
end $$;

-- Unverified sign-ups older than p_hours are removed (privacy notice: "removed after a short period").
create function api_privacy.purge_unverified(p_hours int) returns int
language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; n int;
begin
  select array_agg(cm.customer_id) into v_ids from pdz_customer.contact_methods cm
  join pdz_customer.customer_identity ci using (customer_id)
  where cm.verified_at is null and ci.created_at < now() - make_interval(hours => greatest(p_hours, 1))
    and not exists (select 1 from operations.drop_entries e where e.customer_id = cm.customer_id);
  n := coalesce(array_length(v_ids, 1), 0);
  if n = 0 then return 0; end if;
  delete from pdz_customer.otp_challenges where customer_id = any(v_ids);
  update pdz_customer.customer_identity set name_ct = null, erased_at = now() where customer_id = any(v_ids);
  update pdz_customer.contact_methods set phone_ct = null, phone_lookup = null, phone_last4 = null where customer_id = any(v_ids);
  update operations.customer_status set blocked = true where customer_id = any(v_ids);
  perform security.audit('system', 'retention_job', 'purge_unverified', 'customer', null, 'retention', 'allowed', jsonb_build_object('count', n));
  return n;
end $$;
grant execute on function api_inventory.draft_detail(bytea, uuid) to gw_inventory;
grant execute on function api_privacy.purge_unverified(int) to gw_privacy;
