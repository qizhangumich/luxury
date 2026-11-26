-- Gulf Watch Vault — 0004 public + customer APIs and Daily Drop mechanics.
-- Spec §1 journey, §6 booking flow, §10 drop mechanics & inventory safety.

-- ================================================================ internal helpers
create function operations.require_customer(p_session bytea) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_customer uuid;
begin
  select s.customer_id into v_customer from operations.customer_sessions s
  join operations.customer_status cs using (customer_id)
  where s.session_hash = p_session and not s.revoked and s.expires_at > now() and not cs.blocked;
  if v_customer is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  return v_customer;
end $$;

-- Live state of a drop, computed honestly from real rows (no fabricated urgency).
create function operations.drop_public_state(p_drop operations.daily_drops) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_drop.status = 'cancelled' then 'cancelled'
    when p_drop.status = 'sold' then 'sold'
    when now() < p_drop.opens_at then 'scheduled'
    when now() >= p_drop.closes_at then 'closed'
    when exists (select 1 from operations.inventory_locks l
                 where l.drop_id = p_drop.drop_id and l.status = 'held' and l.expires_at > now()) then 'on_hold'
    else 'open' end;
$$;

-- Expire stale holds and promote the next wait-listed customer (FIFO by claim time),
-- disclosed on /how-it-works. Caller must hold the drop row lock.
create function operations.advance_drop(p_drop_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_drop operations.daily_drops; v_lock operations.inventory_locks; v_next operations.drop_entries;
        v_new_lock uuid; v_res uuid;
begin
  select * into v_drop from operations.daily_drops where drop_id = p_drop_id;
  for v_lock in select * from operations.inventory_locks
                where drop_id = p_drop_id and status = 'held' and expires_at <= now() loop
    update operations.inventory_locks set status = 'expired' where lock_id = v_lock.lock_id;
    update operations.reservations set status = 'expired', updated_at = now()
      where lock_id = v_lock.lock_id and status in ('held','quoted');
    update operations.drop_entries set status = 'expired' where entry_id = v_lock.entry_id;
    update operations.inventory_items set status = 'in_stock', updated_at = now()
      where item_id = v_lock.item_id and status = 'reserved';
  end loop;

  if v_drop.status <> 'scheduled' or now() >= v_drop.closes_at or now() < v_drop.opens_at then
    return;
  end if;
  if exists (select 1 from operations.inventory_locks where item_id = v_drop.item_id and status in ('held','converted')) then
    return;
  end if;
  select * into v_next from operations.drop_entries
   where drop_id = p_drop_id and status = 'waitlisted'
   order by queue_position, claimed_at limit 1;
  if v_next.entry_id is null then return; end if;

  insert into operations.inventory_locks (item_id, drop_id, customer_id, entry_id, status, expires_at)
  values (v_drop.item_id, p_drop_id, v_next.customer_id, v_next.entry_id, 'held',
          now() + make_interval(mins => v_drop.hold_minutes))
  returning lock_id into v_new_lock;
  insert into operations.reservations (customer_id, item_id, public_watch_id, drop_id, lock_id)
  values (v_next.customer_id, v_drop.item_id, v_drop.public_watch_id, p_drop_id, v_new_lock)
  returning reservation_id into v_res;
  update operations.drop_entries set status = 'held' where entry_id = v_next.entry_id;
  update operations.inventory_items set status = 'reserved', updated_at = now() where item_id = v_drop.item_id;
  insert into operations.outbound_messages (customer_id, template_id, params, enqueued_by)
  values (v_next.customer_id, 'drop_hold_offered',
          jsonb_build_object('expires', to_char((now() + make_interval(mins => v_drop.hold_minutes)) at time zone 'Asia/Dubai', 'HH24:MI')),
          'system');
  insert into operations.crm_cases (customer_id, kind, reason_code, public_watch_id, reservation_id)
  values (v_next.customer_id, 'drop_hold', 'waitlist_promoted', v_drop.public_watch_id, v_res);
  perform security.audit('system', 'drop_engine', 'hold_promoted', 'reservation', v_res::text, 'daily_drop', 'allowed');
end $$;

-- ================================================================ api_public (gw_web, gw_ai, gw_seo)
create function api_public.today_drop() returns table (
  drop_id uuid, drop_date date, public_watch_id text, opens_at timestamptz, closes_at timestamptz,
  state text, hold_minutes int, offer_price numeric, currency text, reference_price_aed numeric,
  reference_evidence_label text, reference_evidence_url text)
language sql stable security definer set search_path = '' as $$
  select d.drop_id, d.drop_date, d.public_watch_id, d.opens_at, d.closes_at,
         operations.drop_public_state(d), d.hold_minutes, o.price, o.currency, o.reference_price_aed,
         o.reference_evidence_label, o.reference_evidence_url
  from operations.daily_drops d join public_catalog.offers_public o using (offer_id)
  where d.status <> 'cancelled'
    and d.opens_at <= now() + interval '24 hours' and d.closes_at > now() - interval '12 hours'
  -- prefer the drop that is live now, then the next one to open, then the most recent
  order by case when now() >= d.opens_at and now() < d.closes_at and d.status = 'scheduled' then 0
                when d.opens_at > now() then 1 else 2 end,
           case when d.opens_at > now() then d.opens_at end asc nulls last,
           d.opens_at desc
  limit 1;
$$;

create function api_public.upcoming_drops(p_limit int default 7) returns table (
  drop_date date, public_watch_id text, opens_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select drop_date, public_watch_id, opens_at from operations.daily_drops
  where status = 'scheduled' and opens_at > now() order by opens_at limit least(p_limit, 14);
$$;

-- Media can only be resolved for a published watch (spec §3: publish only approved derivatives).
create function api_public.resolve_media(p_image_key text) returns text
language sql stable security definer set search_path = '' as $$
  select d.image_derivative_dir
  from catalog_staging.media_keys m
  join public_catalog.watches_public w on w.image_key = m.image_key
  join catalog_staging.watch_drafts d on d.item_id = m.item_id
  where m.image_key = p_image_key and d.image_qa = 'approved';
$$;

-- Privacy-safe funnel counters: allow-listed events, normalised path, counts only.
create function api_public.record_event(p_event text, p_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_event not in ('page_view','drop_signup_started','drop_signup_verified','drop_claim',
                     'inquiry_created','whatsapp_click') then
    return;
  end if;
  insert into seo.page_metrics (day, path, event, count)
  values (current_date, left(split_part(split_part(coalesce(p_path,'/'), '?', 1), '#', 1), 200), p_event, 1)
  on conflict (day, path, event) do update set count = seo.page_metrics.count + 1;
end $$;

-- ================================================================ api_customer (gw_customer)
-- Step 1-3 of spec §6: minimal registration -> vault (encrypted) -> random customer id.
create function api_customer.start_registration(
  p_phone_lookup bytea, p_phone_ct bytea, p_phone_last4 text, p_name_ct bytea,
  p_language text, p_region text, p_marketing_opt_in boolean, p_terms_version text,
  p_code_hash bytea
) returns uuid  -- challenge id
language plpgsql security definer set search_path = '' as $$
declare v_customer uuid; v_challenge uuid;
begin
  if not security.hit_rate_limit('otp:' || encode(p_phone_lookup, 'hex'), 5, 3600) then
    perform security.raise_event('otp_rate_limited', 'low', '{}'::jsonb);
    raise exception 'rate limited' using errcode = '53400';
  end if;
  select customer_id into v_customer from pdz_customer.contact_methods where phone_lookup = p_phone_lookup;
  if v_customer is null then
    insert into pdz_customer.customer_identity (name_ct, preferred_language, region)
    values (p_name_ct, p_language, p_region) returning customer_id into v_customer;
    insert into pdz_customer.contact_methods (customer_id, phone_ct, phone_lookup, phone_last4)
    values (v_customer, p_phone_ct, p_phone_lookup, p_phone_last4);
    insert into operations.customer_status (customer_id, language) values (v_customer, p_language);
  else
    -- existing number: do not overwrite verified identity from an unauthenticated form
    update pdz_customer.customer_identity set preferred_language = p_language
      where customer_id = v_customer and erased_at is null;
  end if;
  -- consents recorded separately; participation never implies marketing consent
  insert into pdz_customer.consents (customer_id, purpose, granted, notice_version, source)
  values (v_customer, 'drop_terms', true, p_terms_version, 'web_form'),
         (v_customer, 'privacy_notice', true, p_terms_version, 'web_form'),
         (v_customer, 'marketing_whatsapp', coalesce(p_marketing_opt_in, false), p_terms_version, 'web_form');
  update pdz_customer.otp_challenges set consumed_at = now()
    where customer_id = v_customer and consumed_at is null;
  insert into pdz_customer.otp_challenges (customer_id, code_hash, expires_at)
  values (v_customer, p_code_hash, now() + interval '10 minutes') returning challenge_id into v_challenge;
  -- The code is sent directly by the registration API (it already holds the number the
  -- user just typed); only its keyed hash is stored here.
  return v_challenge;
end $$;

-- Step 4: verify WhatsApp ownership. Returns customer id on success.
create function api_customer.verify_otp(p_challenge uuid, p_code_hash bytea, p_session_hash bytea)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_c pdz_customer.otp_challenges;
begin
  select * into v_c from pdz_customer.otp_challenges where challenge_id = p_challenge for update;
  if v_c.challenge_id is null or v_c.consumed_at is not null or v_c.expires_at < now() or v_c.attempts >= 5 then
    raise exception 'invalid or expired code' using errcode = '28000';
  end if;
  if v_c.code_hash <> p_code_hash then
    update pdz_customer.otp_challenges set attempts = attempts + 1 where challenge_id = p_challenge;
    if v_c.attempts + 1 >= 5 then
      perform security.raise_event('otp_max_attempts', 'medium', jsonb_build_object('challenge', p_challenge));
    end if;
    return null;
  end if;
  update pdz_customer.otp_challenges set consumed_at = now() where challenge_id = p_challenge;
  update pdz_customer.contact_methods set verified_at = coalesce(verified_at, now()), verified_via = 'whatsapp_otp'
    where customer_id = v_c.customer_id;
  update operations.customer_status set verified = true, updated_at = now() where customer_id = v_c.customer_id;
  insert into operations.customer_sessions (session_hash, customer_id, channel, expires_at)
  values (p_session_hash, v_c.customer_id, 'web', now() + interval '14 days');
  perform security.audit('customer', v_c.customer_id::text, 'phone_verified', 'customer', v_c.customer_id::text, 'registration', 'allowed');
  return v_c.customer_id;
end $$;

create function api_customer.end_session(p_session bytea) returns void
language sql security definer set search_path = '' as $$
  update operations.customer_sessions set revoked = true where session_hash = p_session;
$$;

create function api_customer.me(p_session bytea) returns table (
  customer_id uuid, language text, verified boolean, marketing_opt_in boolean, phone_last4 text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := operations.require_customer(p_session);
begin
  return query select cs.customer_id, cs.language, cs.verified,
    pdz_customer.has_consent(v, 'marketing_whatsapp'), cm.phone_last4
  from operations.customer_status cs join pdz_customer.contact_methods cm using (customer_id)
  where cs.customer_id = v;
end $$;

create function api_customer.set_marketing_consent(p_session bytea, p_granted boolean, p_source text)
returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := operations.require_customer(p_session);
begin
  insert into pdz_customer.consents (customer_id, purpose, granted, notice_version, source)
  values (v, 'marketing_whatsapp', p_granted, 'current', coalesce(p_source, 'web_form'));
  if not p_granted then  -- spec §6.9: withdrawal immediately disables promotional sends
    update operations.outbound_messages m set status = 'suppressed', error_code = 'consent_withdrawn'
    from operations.message_templates t
    where m.template_id = t.template_id and t.purpose = 'marketing' and m.customer_id = v and m.status = 'queued';
  end if;
  perform security.audit('customer', v::text, 'marketing_consent', 'customer', v::text, 'consent', 'allowed',
                         jsonb_build_object('granted', p_granted));
end $$;

-- Advance sign-up for a specific drop (required before it opens, spec §10).
create function api_customer.join_drop(p_session bytea, p_drop_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := operations.require_customer(p_session); v_drop operations.daily_drops; v_verified boolean;
begin
  select verified into v_verified from operations.customer_status where customer_id = v;
  if not v_verified then raise exception 'phone not verified' using errcode = '28000'; end if;
  select * into v_drop from operations.daily_drops where drop_id = p_drop_id;
  if v_drop.drop_id is null or v_drop.status <> 'scheduled' then
    raise exception 'drop unavailable' using errcode = 'P0002';
  end if;
  if now() >= v_drop.opens_at then
    return 'registration_closed';   -- advance registration only; disclosed rule
  end if;
  insert into operations.drop_entries (drop_id, customer_id) values (p_drop_id, v)
  on conflict (drop_id, customer_id) do nothing;
  return 'registered';
end $$;

-- The atomic claim (spec §10). Row lock on the drop serialises claims; the
-- partial unique index on inventory_locks is the final guarantee.
create function api_customer.claim_drop(p_session bytea, p_drop_id uuid)
returns table (result text, reservation_id uuid, hold_expires_at timestamptz, queue_position int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := operations.require_customer(p_session); v_drop operations.daily_drops;
        v_entry operations.drop_entries; v_lock uuid; v_res uuid; v_exp timestamptz; v_pos int;
begin
  select * into v_drop from operations.daily_drops where drop_id = p_drop_id for update;
  if v_drop.drop_id is null then raise exception 'drop unavailable' using errcode = 'P0002'; end if;
  perform operations.advance_drop(p_drop_id);
  select * into v_drop from operations.daily_drops where drop_id = p_drop_id;
  if v_drop.status <> 'scheduled' or now() < v_drop.opens_at or now() >= v_drop.closes_at then
    return query select 'not_open'::text, null::uuid, null::timestamptz, null::int; return;
  end if;
  select * into v_entry from operations.drop_entries e where e.drop_id = p_drop_id and e.customer_id = v for update;
  if v_entry.entry_id is null or v_entry.registered_at >= v_drop.opens_at then
    return query select 'not_eligible'::text, null::uuid, null::timestamptz, null::int; return;
  end if;
  if v_entry.status = 'held' then
    return query select 'already_held'::text, r.reservation_id, l.expires_at, null::int
      from operations.reservations r join operations.inventory_locks l using (lock_id)
      where l.entry_id = v_entry.entry_id and l.status = 'held'; return;
  end if;
  if v_entry.status = 'waitlisted' then
    return query select 'waitlisted'::text, null::uuid, null::timestamptz, v_entry.queue_position; return;
  end if;
  if v_entry.status in ('declined','expired','won','closed') then
    return query select 'not_eligible'::text, null::uuid, null::timestamptz, null::int; return;
  end if;

  if exists (select 1 from operations.inventory_locks where item_id = v_drop.item_id and status in ('held','converted')) then
    select coalesce(max(e.queue_position), 0) + 1 into v_pos from operations.drop_entries e where e.drop_id = p_drop_id;
    update operations.drop_entries set status = 'waitlisted', claimed_at = now(), queue_position = v_pos
      where entry_id = v_entry.entry_id;
    perform api_public.record_event('drop_claim', '/daily-drop');
    return query select 'waitlisted'::text, null::uuid, null::timestamptz, v_pos; return;
  end if;

  v_exp := now() + make_interval(mins => v_drop.hold_minutes);
  insert into operations.inventory_locks (item_id, drop_id, customer_id, entry_id, status, expires_at)
  values (v_drop.item_id, p_drop_id, v, v_entry.entry_id, 'held', v_exp) returning lock_id into v_lock;
  insert into operations.reservations (customer_id, item_id, public_watch_id, drop_id, lock_id)
  values (v, v_drop.item_id, v_drop.public_watch_id, p_drop_id, v_lock) returning reservations.reservation_id into v_res;
  update operations.drop_entries set status = 'held', claimed_at = now() where entry_id = v_entry.entry_id;
  update operations.inventory_items set status = 'reserved', updated_at = now() where item_id = v_drop.item_id;
  insert into operations.crm_cases (customer_id, kind, reason_code, public_watch_id, reservation_id)
  values (v, 'drop_hold', 'claimed', v_drop.public_watch_id, v_res);
  perform api_public.record_event('drop_claim', '/daily-drop');
  perform security.audit('customer', v::text, 'drop_claim', 'reservation', v_res::text, 'daily_drop', 'allowed');
  return query select 'held'::text, v_res, v_exp, null::int;
end $$;

create function api_customer.decline_hold(p_session bytea, p_reservation_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := operations.require_customer(p_session); v_r operations.reservations;
begin
  select * into v_r from operations.reservations where reservation_id = p_reservation_id and customer_id = v;
  if v_r.reservation_id is null then raise exception 'not found' using errcode = 'P0002'; end if;
  perform 1 from operations.daily_drops where drop_id = v_r.drop_id for update;
  if v_r.status not in ('held','quoted') then return; end if;
  update operations.reservations set status = 'declined', updated_at = now() where reservation_id = p_reservation_id;
  update operations.inventory_locks set status = 'released' where lock_id = v_r.lock_id and status = 'held';
  update operations.drop_entries e set status = 'declined' from operations.inventory_locks l
    where l.lock_id = v_r.lock_id and e.entry_id = l.entry_id;
  update operations.inventory_items set status = 'in_stock', updated_at = now() where item_id = v_r.item_id and status = 'reserved';
  if v_r.drop_id is not null then perform operations.advance_drop(v_r.drop_id); end if;
end $$;

-- Ownership is enforced here: only rows whose customer_id = session customer.
create function api_customer.my_reservations(p_session bytea) returns table (
  reservation_id uuid, public_watch_id text, status text, quoted_price_aed numeric,
  quote_expires_at timestamptz, hold_expires_at timestamptz, order_status text, delivery_estimate text,
  created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := operations.require_customer(p_session);
begin
  return query select r.reservation_id, r.public_watch_id, r.status, r.quoted_price_aed, r.quote_expires_at,
    case when l.status = 'held' then l.expires_at end, o.status, o.delivery_estimate, r.created_at
  from operations.reservations r join operations.inventory_locks l using (lock_id)
  left join operations.order_status o using (reservation_id)
  where r.customer_id = v order by r.created_at desc limit 50;
end $$;

create function api_customer.my_drop_entries(p_session bytea) returns table (
  drop_id uuid, drop_date date, public_watch_id text, status text, queue_position int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := operations.require_customer(p_session);
begin
  return query select e.drop_id, d.drop_date, d.public_watch_id, e.status, e.queue_position
  from operations.drop_entries e join operations.daily_drops d using (drop_id)
  where e.customer_id = v order by d.drop_date desc limit 50;
end $$;

create function api_customer.create_inquiry(p_session bytea, p_public_watch_id text, p_summary_redacted text, p_body_ct bytea)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := operations.require_customer(p_session); v_id uuid;
begin
  if not security.hit_rate_limit('inq:' || v::text, 10, 86400) then
    raise exception 'rate limited' using errcode = '53400';
  end if;
  if p_public_watch_id is not null and not exists (select 1 from public_catalog.watches_public where public_watch_id = p_public_watch_id) then
    raise exception 'unknown watch' using errcode = 'P0002';
  end if;
  insert into operations.inquiries (customer_id, public_watch_id, channel, summary_redacted)
  values (v, p_public_watch_id, 'web', left(p_summary_redacted, 1000)) returning inquiry_id into v_id;
  if p_body_ct is not null then
    insert into pdz_customer.conversation_archive (customer_id, channel, direction, author, body_ct, retain_until)
    values (v, 'web', 'inbound', 'customer', p_body_ct, now() + interval '24 months');
  end if;
  insert into operations.crm_cases (customer_id, kind, reason_code, summary_redacted, public_watch_id)
  values (v, 'inquiry', 'web_inquiry', left(p_summary_redacted, 1000), p_public_watch_id);
  perform api_public.record_event('inquiry_created', '/watches');
  return v_id;
end $$;
