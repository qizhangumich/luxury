-- Gulf Watch Vault — 0005 AI Interaction Zone + messaging gateway.
-- Spec §4.4, §6.7, §7. The AI role can EXECUTE only these enumerated functions.
-- It has no table privileges, no access to pdz_* schemas, and never receives a
-- phone number: identity is bound to an opaque conversation session created by
-- the messaging service, and every call re-validates that session.

-- ================================================================ messaging (gw_messaging)
-- Inbound WhatsApp: resolve keyed lookup token -> opaque conversation session.
create function api_messaging.open_conversation(p_phone_lookup bytea, p_session_hash bytea)
returns table (customer_id uuid, verified boolean, language text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_customer uuid; v_verified boolean;
begin
  select cm.customer_id, cm.verified_at is not null into v_customer, v_verified
  from pdz_customer.contact_methods cm where cm.phone_lookup = p_phone_lookup;
  if v_customer is null then
    return;   -- unknown number: the AI may only answer public questions
  end if;
  if v_verified then
    insert into operations.customer_sessions (session_hash, customer_id, channel, expires_at)
    values (p_session_hash, v_customer, 'whatsapp', now() + interval '30 minutes');
  end if;
  return query select cs.customer_id, cs.verified, cs.language
               from operations.customer_status cs where cs.customer_id = v_customer;
end $$;

create function api_messaging.archive_message(
  p_customer uuid, p_direction text, p_author text, p_body_ct bytea, p_retain_days int)
returns void language sql security definer set search_path = '' as $$
  insert into pdz_customer.conversation_archive (customer_id, channel, direction, author, body_ct, retain_until)
  values (p_customer, 'whatsapp', p_direction, p_author, p_body_ct,
          now() + make_interval(days => least(greatest(p_retain_days, 1), 730)));
$$;

-- Inbound "STOP"/"إلغاء" handling: immediate marketing opt-out by lookup token.
create function api_messaging.opt_out_by_lookup(p_phone_lookup bytea) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select customer_id into v from pdz_customer.contact_methods where phone_lookup = p_phone_lookup;
  if v is null then return false; end if;
  insert into pdz_customer.consents (customer_id, purpose, granted, notice_version, source)
  values (v, 'marketing_whatsapp', false, 'current', 'whatsapp_reply');
  update operations.outbound_messages m set status = 'suppressed', error_code = 'consent_withdrawn'
  from operations.message_templates t
  where m.template_id = t.template_id and t.purpose = 'marketing' and m.customer_id = v and m.status = 'queued';
  perform security.audit('service', 'messaging', 'marketing_opt_out', 'customer', v::text, 'consent', 'allowed');
  return true;
end $$;

-- Outbound worker: claims queued messages and resolves destinations INSIDE the
-- vault boundary. Consent is re-checked at send time (opt-out after enqueue wins).
create function api_messaging.claim_outbound(p_limit int)
returns table (message_id uuid, customer_id uuid, template_id text, purpose text, params jsonb,
               language text, body text, phone_ct bytea)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  update operations.outbound_messages m set status = 'suppressed', error_code = 'no_marketing_consent'
  from operations.message_templates t
  where m.template_id = t.template_id and m.status = 'queued' and t.purpose = 'marketing'
    and not pdz_customer.has_consent(m.customer_id, 'marketing_whatsapp');
  return query
  with picked as (
    select m.message_id from operations.outbound_messages m
    join pdz_customer.contact_methods cm on cm.customer_id = m.customer_id
    join pdz_customer.customer_identity ci on ci.customer_id = m.customer_id
    where m.status = 'queued' and ci.erased_at is null and cm.phone_ct is not null
    order by m.created_at limit least(p_limit, 100) for update of m skip locked)
  update operations.outbound_messages m set status = 'sending'
  from picked, operations.message_templates t, pdz_customer.contact_methods cm, operations.customer_status cs
  where m.message_id = picked.message_id and t.template_id = m.template_id
    and cm.customer_id = m.customer_id and cs.customer_id = m.customer_id
  returning m.message_id, m.customer_id, m.template_id, t.purpose, m.params, cs.language,
            case when cs.language = 'ar' then t.body_ar else t.body_en end, cm.phone_ct;
end $$;

create function api_messaging.mark_outbound(p_message_id uuid, p_ok boolean, p_error text)
returns void language sql security definer set search_path = '' as $$
  update operations.outbound_messages
  set status = case when p_ok then 'sent' else 'failed' end, sent_at = case when p_ok then now() end,
      error_code = left(p_error, 60)
  where message_id = p_message_id and status = 'sending';
$$;


-- ================================================================ AI gateway (gw_ai)
create function ai_gateway.session_customer(p_session bytea) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select s.customer_id into v from operations.customer_sessions s
  where s.session_hash = p_session and s.channel = 'whatsapp' and not s.revoked and s.expires_at > now();
  return v;  -- null = anonymous / unverified conversation
end $$;

create function ai_gateway.deny(p_session bytea, p_tool text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform security.audit('ai', coalesce(ai_gateway.session_customer(p_session)::text, 'anonymous'),
                         'tool:' || left(p_tool, 60), null, null, 'customer_assistance', 'denied',
                         jsonb_build_object('reason', left(p_reason, 120)));
  perform security.raise_event('ai_tool_denied', 'low', jsonb_build_object('tool', left(p_tool, 60), 'reason', left(p_reason, 120)));
end $$;

create function ai_gateway.list_public_watches(p_filters jsonb) returns table (
  public_watch_id text, title_en text, title_ar text, collection text, reference text,
  specs jsonb, is_available boolean, evidence_tier text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_limit int := least(coalesce((p_filters->>'limit')::int, 8), 12);
begin
  return query select w.public_watch_id, w.title_en, w.title_ar, w.collection, w.reference, w.specs,
                      w.is_available, w.evidence_tier
  from public_catalog.watches_public w
  where (p_filters->>'collection' is null or w.collection ilike '%' || (p_filters->>'collection') || '%')
    and (p_filters->>'material' is null or w.specs->'material' ? (p_filters->>'material'))
    and (p_filters->>'movement' is null or w.specs->'movement' ? (p_filters->>'movement'))
    and (coalesce((p_filters->>'available_only')::boolean, true) = false or w.is_available)
  order by w.published_at desc limit v_limit;
end $$;

create function ai_gateway.get_public_watch_details(p_public_watch_id text) returns table (
  public_watch_id text, title_en text, title_ar text, description_en text, description_ar text,
  collection text, collection_confidence text, reference text, specs jsonb, evidence_tier text,
  evidence_summary_en text, evidence_summary_ar text, is_available boolean)
language sql stable security definer set search_path = '' as $$
  select w.public_watch_id, w.title_en, w.title_ar, w.description_en, w.description_ar, w.collection,
         w.collection_confidence, w.reference, w.specs, w.evidence_tier, w.evidence_summary_en,
         w.evidence_summary_ar, w.is_available
  from public_catalog.watches_public w where w.public_watch_id = p_public_watch_id;
$$;

create function ai_gateway.get_approved_offer(p_public_watch_id text) returns table (
  kind text, price numeric, currency text, reference_price_aed numeric, reference_evidence_label text,
  terms_en text, terms_ar text, drop_date date, drop_state text)
language sql stable security definer set search_path = '' as $$
  select o.kind, o.price, o.currency, o.reference_price_aed, o.reference_evidence_label, o.terms_en, o.terms_ar,
         d.drop_date, operations.drop_public_state(d)
  from public_catalog.offers_public o
  left join operations.daily_drops d on d.offer_id = o.offer_id and d.status <> 'cancelled'
  where o.public_watch_id = p_public_watch_id and o.status = 'approved';
$$;

create function ai_gateway.join_daily_drop(p_session bytea, p_drop_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := ai_gateway.session_customer(p_session); v_drop operations.daily_drops;
begin
  if v is null then
    perform ai_gateway.deny(p_session, 'join_daily_drop', 'no_verified_session');
    return 'verification_required';
  end if;
  select * into v_drop from operations.daily_drops where drop_id = p_drop_id;
  if v_drop.drop_id is null or v_drop.status <> 'scheduled' then return 'drop_unavailable'; end if;
  if now() >= v_drop.opens_at then return 'registration_closed'; end if;
  insert into operations.drop_entries (drop_id, customer_id) values (p_drop_id, v)
  on conflict (drop_id, customer_id) do nothing;
  perform security.audit('ai', v::text, 'tool:join_daily_drop', 'drop', p_drop_id::text, 'customer_assistance', 'allowed');
  return 'registered';
end $$;

create function ai_gateway.get_my_reservation_status(p_session bytea, p_reservation_id uuid) returns table (
  reservation_id uuid, public_watch_id text, status text, hold_expires_at timestamptz,
  quoted_price_aed numeric, order_status text, delivery_estimate text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v uuid := ai_gateway.session_customer(p_session);
begin
  if v is null then
    perform ai_gateway.deny(p_session, 'get_my_reservation_status', 'no_verified_session');
    return;
  end if;
  if p_reservation_id is not null and not exists (
       select 1 from operations.reservations r where r.reservation_id = p_reservation_id and r.customer_id = v) then
    perform ai_gateway.deny(p_session, 'get_my_reservation_status', 'not_owner_or_missing');
    return;   -- identical empty answer for "not yours" and "doesn't exist" (no enumeration oracle)
  end if;
  perform security.audit('ai', v::text, 'tool:get_my_reservation_status', 'reservation',
                         coalesce(p_reservation_id::text, 'all_own'), 'customer_assistance', 'allowed');
  return query select r.reservation_id, r.public_watch_id, r.status,
    case when l.status = 'held' then l.expires_at end, r.quoted_price_aed, o.status, o.delivery_estimate
  from operations.reservations r join operations.inventory_locks l using (lock_id)
  left join operations.order_status o using (reservation_id)
  where r.customer_id = v and (p_reservation_id is null or r.reservation_id = p_reservation_id)
  order by r.created_at desc limit 5;
end $$;

create function ai_gateway.create_customer_inquiry(p_session bytea, p_public_watch_id text, p_summary_redacted text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := ai_gateway.session_customer(p_session); v_id uuid;
begin
  if v is null then
    perform ai_gateway.deny(p_session, 'create_customer_inquiry', 'no_verified_session'); return null;
  end if;
  if not security.hit_rate_limit('ai_inq:' || v::text, 5, 86400) then
    perform ai_gateway.deny(p_session, 'create_customer_inquiry', 'rate_limited'); return null;
  end if;
  if p_public_watch_id is not null and not exists (select 1 from public_catalog.watches_public w where w.public_watch_id = p_public_watch_id) then
    p_public_watch_id := null;
  end if;
  insert into operations.inquiries (customer_id, public_watch_id, channel, summary_redacted)
  values (v, p_public_watch_id, 'whatsapp', left(coalesce(p_summary_redacted, ''), 1000)) returning inquiry_id into v_id;
  insert into operations.crm_cases (customer_id, kind, reason_code, summary_redacted, public_watch_id)
  values (v, 'inquiry', 'ai_inquiry', left(coalesce(p_summary_redacted, ''), 1000), p_public_watch_id);
  perform security.audit('ai', v::text, 'tool:create_customer_inquiry', 'inquiry', v_id::text, 'customer_assistance', 'allowed');
  return v_id;
end $$;

create function ai_gateway.request_human_handoff(p_session bytea, p_reason_code text, p_summary_redacted text, p_public_watch_id text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := ai_gateway.session_customer(p_session); v_case uuid;
begin
  if p_reason_code not in ('payment_or_closing','discount_request','authenticity_question','condition_question',
       'complaint_or_return','privacy_request','unusual_shipping','possible_fraud','identity_unclear',
       'verification_failed','customer_asked_for_human','permission_boundary') then
    p_reason_code := 'permission_boundary';
  end if;
  if v is null then
    -- anonymous / unverified sender: no case bound to an identity; ask them to verify via the website
    perform ai_gateway.deny(p_session, 'request_human_handoff', 'no_verified_session');
    return null;
  end if;
  insert into operations.crm_cases (customer_id, kind, reason_code, summary_redacted, public_watch_id)
  values (v, case when p_reason_code = 'privacy_request' then 'privacy'
                  when p_reason_code = 'complaint_or_return' then 'complaint' else 'handoff' end,
          p_reason_code, left(coalesce(p_summary_redacted, ''), 1000),
          (select w.public_watch_id from public_catalog.watches_public w where w.public_watch_id = p_public_watch_id))
  returning case_id into v_case;
  perform security.audit('ai', v::text, 'tool:request_human_handoff', 'crm_case', v_case::text, 'customer_assistance', 'allowed',
                         jsonb_build_object('reason', p_reason_code));
  return v_case;
end $$;

-- The AI chooses a template, never a destination. Customer comes from the session.
create function ai_gateway.send_customer_message(p_session bytea, p_template_id text) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := ai_gateway.session_customer(p_session); v_t operations.message_templates;
begin
  select * into v_t from operations.message_templates where template_id = p_template_id;
  if v is null or v_t.template_id is null or not v_t.approved or not v_t.ai_allowed then
    perform ai_gateway.deny(p_session, 'send_customer_message', 'template_not_allowed_or_no_session');
    return 'denied';
  end if;
  if v_t.purpose = 'marketing' and not pdz_customer.has_consent(v, 'marketing_whatsapp') then
    perform ai_gateway.deny(p_session, 'send_customer_message', 'no_marketing_consent');
    return 'denied';
  end if;
  insert into operations.outbound_messages (customer_id, template_id, enqueued_by) values (v, p_template_id, 'ai');
  perform security.audit('ai', v::text, 'tool:send_customer_message', 'template', p_template_id, 'customer_assistance', 'allowed');
  return 'queued';
end $$;
