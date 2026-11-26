-- Gulf Watch Vault — 0001 foundation: service roles, schemas, audit, rate limits.
-- Spec §4 (Protected Data Zone), §5 (least privilege), §8.5 (auditability).
--
-- Design rules enforced from here on:
--   * Every data table lives in a non-API schema. Service roles get NO usage on
--     those schemas (except read-only public_catalog). They reach data only via
--     SECURITY DEFINER functions in api_* / ai_gateway schemas that validate
--     identity, ownership and purpose, and write audit records.
--   * Default deny: EXECUTE is revoked from PUBLIC on every function.
--   * Supabase `anon` / `authenticated` / `service_role` are never granted anything
--     here; customer-facing services never use service_role (spec §5).

-- ---------------------------------------------------------------- roles
do $$
declare r text;
begin
  foreach r in array array[
    'gw_web',          -- public website rendering (catalog + funnel counters)
    'gw_customer',     -- customer registration / own records (web)
    'gw_ai',           -- customer-facing WhatsApp AI tool gateway
    'gw_messaging',    -- WhatsApp send/receive worker (resolves destinations)
    'gw_admin_auth',   -- back-office login + session issuance
    'gw_crm',          -- sales representatives
    'gw_inventory',    -- inventory managers (staging, publication, drops)
    'gw_pricing',      -- finance/pricing managers (costs, approvals)
    'gw_privacy',      -- privacy administrators (rights requests)
    'gw_seo',          -- SEO agent (published catalog + aggregates only)
    'gw_import',       -- inventory import pipeline
    'gw_auditor'       -- security review (audit log read)
  ] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin noinherit', r);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- schemas
create schema if not exists public_catalog;   -- approved fields only
create schema if not exists catalog_staging;  -- internal non-secret drafts
create schema if not exists operations;       -- opaque IDs + state only
create schema if not exists pdz_customer;     -- Customer Privacy Vault
create schema if not exists pdz_commercial;   -- Commercial Secrets Vault
create schema if not exists security;         -- audit, admin identities, events
create schema if not exists seo;              -- aggregates + drafts, no PII
-- API surfaces (functions only)
create schema if not exists api_public;
create schema if not exists api_customer;
create schema if not exists ai_gateway;
create schema if not exists api_messaging;
create schema if not exists api_admin;
create schema if not exists api_crm;
create schema if not exists api_inventory;
create schema if not exists api_pricing;
create schema if not exists api_privacy;
create schema if not exists api_seo;
create schema if not exists api_import;

revoke all on schema public_catalog, catalog_staging, operations, pdz_customer, pdz_commercial,
  security, seo, api_public, api_customer, ai_gateway, api_messaging, api_admin, api_crm,
  api_inventory, api_pricing, api_privacy, api_seo, api_import from public;

alter default privileges revoke execute on functions from public;

-- ---------------------------------------------------------------- audit log
create table security.access_audit (
  audit_id     bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor_type   text not null check (actor_type in ('admin','customer','ai','service','system')),
  actor_id     text,              -- opaque id only (admin uuid / customer uuid / service name)
  action       text not null,
  target_type  text,
  target_id    text,              -- opaque id only, never PII
  purpose      text,
  outcome      text not null check (outcome in ('allowed','denied','error')),
  details      jsonb not null default '{}'::jsonb,  -- must never contain PII
  prev_hash    bytea,
  row_hash     bytea not null
);
create index on security.access_audit (at);
create index on security.access_audit (actor_type, actor_id);

-- tamper-evident hash chain + append-only
create function security.audit_chain() returns trigger
language plpgsql set search_path = '' as $$
declare v_prev bytea;
begin
  select row_hash into v_prev from security.access_audit order by audit_id desc limit 1;
  new.prev_hash := v_prev;
  new.row_hash := sha256(coalesce(v_prev, '\x'::bytea) || convert_to(
    concat_ws('|', new.at::text, new.actor_type, new.actor_id, new.action, new.target_type,
              new.target_id, new.purpose, new.outcome, new.details::text), 'UTF8'));
  return new;
end $$;
create trigger audit_chain before insert on security.access_audit
  for each row execute function security.audit_chain();

create function security.forbid_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'append-only table %', tg_table_name using errcode = '42501';
end $$;
create trigger audit_append_only before update or delete on security.access_audit
  for each row execute function security.forbid_mutation();

create function security.audit(
  p_actor_type text, p_actor_id text, p_action text, p_target_type text, p_target_id text,
  p_purpose text, p_outcome text, p_details jsonb default '{}'::jsonb
) returns void language sql security definer set search_path = '' as $$
  insert into security.access_audit (actor_type, actor_id, action, target_type, target_id, purpose, outcome, details, row_hash)
  values (p_actor_type, p_actor_id, p_action, p_target_type, p_target_id, p_purpose, p_outcome, coalesce(p_details, '{}'::jsonb), '\x');
$$;

create function security.verify_audit_chain() returns table (ok boolean, first_bad_id bigint)
language plpgsql security definer set search_path = '' as $$
declare r record; v_prev bytea := null; v_calc bytea;
begin
  for r in select * from security.access_audit order by audit_id loop
    v_calc := sha256(coalesce(v_prev, '\x'::bytea) || convert_to(
      concat_ws('|', r.at::text, r.actor_type, r.actor_id, r.action, r.target_type,
                r.target_id, r.purpose, r.outcome, r.details::text), 'UTF8'));
    if r.row_hash <> v_calc or r.prev_hash is distinct from v_prev then
      ok := false; first_bad_id := r.audit_id; return next; return;
    end if;
    v_prev := r.row_hash;
  end loop;
  ok := true; first_bad_id := null; return next;
end $$;

-- ---------------------------------------------------------------- security events (alerting feed)
create table security.security_events (
  event_id  bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  kind      text not null,     -- e.g. ai_tool_denied, bulk_read, failed_login, otp_abuse
  severity  text not null check (severity in ('info','low','medium','high','critical')),
  details   jsonb not null default '{}'::jsonb
);
create index on security.security_events (at);

create function security.raise_event(p_kind text, p_severity text, p_details jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into security.security_events (kind, severity, details) values (p_kind, p_severity, coalesce(p_details,'{}'::jsonb));
$$;

-- ---------------------------------------------------------------- rate limiting (fixed window)
create table security.rate_limits (
  bucket        text not null,       -- hashed key (never raw phone/IP)
  window_start  timestamptz not null,
  hits          int not null default 0,
  primary key (bucket, window_start)
);

create function security.hit_rate_limit(p_bucket text, p_max int, p_window_seconds int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_start timestamptz; v_hits int;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into security.rate_limits (bucket, window_start, hits) values (p_bucket, v_start, 1)
  on conflict (bucket, window_start) do update set hits = security.rate_limits.hits + 1
  returning hits into v_hits;
  return v_hits <= p_max;  -- true = allowed
end $$;

-- ---------------------------------------------------------------- back-office identities
create table security.admin_users (
  admin_id         uuid primary key default gen_random_uuid(),
  email            text not null unique,
  display_name     text not null,
  roles            text[] not null default '{}' check (roles <@ array[
                      'owner','sales_rep','sales_lead','inventory_manager','finance_manager',
                      'privacy_admin','seo_editor','security_reviewer']::text[]),
  password_hash    text not null,          -- scrypt, computed in app
  totp_secret_ct   bytea,                  -- encrypted with app key
  mfa_enrolled     boolean not null default false,
  disabled         boolean not null default false,
  created_at       timestamptz not null default now()
);

create table security.admin_sessions (
  session_hash  bytea primary key,         -- sha256(token); token never stored
  admin_id      uuid not null references security.admin_users,
  aal           text not null check (aal in ('password','mfa')),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  reauth_at     timestamptz not null default now(),
  revoked       boolean not null default false
);

-- Validates a back-office session inside the database. Every privileged API
-- function calls this, so a leaked service credential alone is not enough.
create function security.require_admin(p_session bytea, p_any_role text[], p_fresh_minutes int default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_admin uuid; v_roles text[]; v_reauth timestamptz;
begin
  select s.admin_id, u.roles, s.reauth_at into v_admin, v_roles, v_reauth
  from security.admin_sessions s join security.admin_users u using (admin_id)
  where s.session_hash = p_session and not s.revoked and s.expires_at > now()
    and s.aal = 'mfa' and not u.disabled;
  if v_admin is null then
    perform security.raise_event('admin_session_invalid', 'medium', '{}'::jsonb);
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not (v_roles && (p_any_role || array['owner'])) then
    perform security.audit('admin', v_admin::text, 'role_check', null, null, null, 'denied',
                           jsonb_build_object('required', p_any_role));
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_fresh_minutes is not null and v_reauth < now() - make_interval(mins => p_fresh_minutes) then
    raise exception 'reauthentication required' using errcode = '28P01';
  end if;
  return v_admin;
end $$;

create function security.admin_has_role(p_admin uuid, p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from security.admin_users where admin_id = p_admin
                 and (p_role = any(roles) or 'owner' = any(roles)));
$$;

create table security.privacy_requests (
  request_id    uuid primary key default gen_random_uuid(),
  customer_id   uuid,                      -- opaque; identity stays in pdz_customer
  kind          text not null check (kind in ('access','correction','deletion','marketing_withdrawal','objection')),
  status        text not null default 'open' check (status in ('open','in_progress','completed','rejected')),
  received_via  text not null,
  created_at    timestamptz not null default now(),
  due_at        timestamptz not null default now() + interval '30 days',
  handled_by    uuid references security.admin_users,
  notes_redacted text
);

alter table security.access_audit enable row level security;
alter table security.security_events enable row level security;
alter table security.rate_limits enable row level security;
alter table security.admin_users enable row level security;
alter table security.admin_sessions enable row level security;
alter table security.privacy_requests enable row level security;
