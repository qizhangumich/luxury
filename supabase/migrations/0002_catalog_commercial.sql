-- Gulf Watch Vault — 0002 inventory, Commercial Secrets Vault, staging, public catalog.
-- Spec §1, §3, §4.2, §4.3, §9, §10.

-- ---------------------------------------------------------------- operational stock (opaque)
create table operations.inventory_items (
  item_id     uuid primary key default gen_random_uuid(),
  status      text not null default 'in_stock'
              check (status in ('in_stock','reserved','sold','withdrawn')),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- Commercial Secrets Vault
create table pdz_commercial.watch_internal (
  item_id             uuid primary key references operations.inventory_items,
  inventory_no        int not null unique check (inventory_no between 1 and 100000),
  model_ref           text not null,                 -- original reference as supplied
  serial_no           text,                          -- RESTRICTED: never published
  source_retail_hkd   numeric(14,2),                 -- supplier list price, NOT verified MSRP
  source_pdf_page     int,
  source_image_sha256 text,
  provenance          jsonb not null default '{}'::jsonb,   -- workbook/pdf hashes, import run
  evidence            jsonb not null default '{}'::jsonb,   -- grades, URLs, limits (raw)
  imported_at         timestamptz not null default now()
);

create table pdz_commercial.supplier_records (
  supplier_id     uuid primary key default gen_random_uuid(),
  name            text not null,
  terms           text,
  negotiation_notes text,
  created_at      timestamptz not null default now()
);

create table pdz_commercial.purchase_costs (
  item_id      uuid primary key references operations.inventory_items,
  supplier_id  uuid references pdz_commercial.supplier_records,
  cost_hkd     numeric(14,2) not null,
  basis        text not null,          -- e.g. 'workbook purchase discount 0.25 x source list price'
  recorded_at  timestamptz not null default now()
);

create table pdz_commercial.price_rules (
  rule_key     text primary key,
  value        numeric not null,
  description  text not null,
  updated_at   timestamptz not null default now()
);
insert into pdz_commercial.price_rules (rule_key, value, description) values
  ('drop_ratio', 0.28, 'Daily Drop price = ratio x verified reference retail price (spec: 2.8 = 28%)'),
  ('landed_cost_pct', 0.04, 'PLACEHOLDER: freight/insurance/handling as share of cost — finance must set'),
  ('min_margin_pct', 0.05, 'PLACEHOLDER: minimum margin over landed cost — finance must set');

create table pdz_commercial.fx_rates (
  currency     text primary key,        -- value = units of AED per 1 unit of currency
  aed_per_unit numeric(18,8) not null,
  as_of        date not null,
  source       text not null
);
insert into pdz_commercial.fx_rates values
  ('AED', 1, current_date, 'identity'),
  ('HKD', 0.4686, current_date, 'Franck_Muller_Master_Workbook_v4 overview (editable)'),
  ('USD', 3.6725, current_date, 'AED USD peg');

-- Price approvals: verified reference retail + evidence, computed offer, floor check.
create table pdz_commercial.approval_history (
  approval_id          uuid primary key default gen_random_uuid(),
  item_id              uuid not null references operations.inventory_items,
  reference_price      numeric(14,2) not null check (reference_price > 0),
  reference_currency   text not null,
  reference_price_aed  numeric(14,2) not null,
  evidence_url         text not null check (evidence_url ~ '^https://'),
  evidence_label       text not null,
  offer_price_aed      numeric(14,2) not null,
  floor_ok             boolean not null,
  status               text not null check (status in ('approved','rejected_below_floor','revoked')),
  approved_by          uuid references security.admin_users,
  approved_at          timestamptz not null default now(),
  note                 text
);
create unique index approval_one_active on pdz_commercial.approval_history (item_id) where status = 'approved';

-- Floor check usable by other definer functions; returns only a boolean so
-- callers (sales, AI, publication) never learn cost or minimum price.
create function pdz_commercial.offer_meets_floor(p_item uuid, p_price_aed numeric)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_cost_aed numeric; v_landed numeric; v_margin numeric;
begin
  select pc.cost_hkd * fx.aed_per_unit into v_cost_aed
  from pdz_commercial.purchase_costs pc, pdz_commercial.fx_rates fx
  where pc.item_id = p_item and fx.currency = 'HKD';
  if v_cost_aed is null then return false; end if;   -- unknown cost => never approve
  select value into v_landed from pdz_commercial.price_rules where rule_key = 'landed_cost_pct';
  select value into v_margin from pdz_commercial.price_rules where rule_key = 'min_margin_pct';
  return p_price_aed >= v_cost_aed * (1 + v_landed) * (1 + v_margin);
end $$;

-- ---------------------------------------------------------------- internal staging (non-secret)
create table catalog_staging.watch_drafts (
  item_id               uuid primary key references operations.inventory_items,
  reference             text not null,                 -- model reference (public once approved)
  collection_en         text,
  collection_confidence text not null default 'unknown'
                        check (collection_confidence in ('confirmed','probable','tentative','unknown')),
  specs                 jsonb not null default '{}'::jsonb,   -- decoded from code key, with basis
  evidence_tier         text not null default 'D' check (evidence_tier in ('A','B','C','D')),
  evidence_summary_en   text,
  evidence_urls         text[] not null default '{}',
  image_flags           text[] not null default '{}',
  image_derivative_dir  text,                          -- restricted path, resolved server-side
  image_qa              text not null default 'pending'
                        check (image_qa in ('pending','approved','rejected','needs_photography')),
  check_merchandise     boolean not null default false,  -- condition, completeness, availability
  check_authenticity    boolean not null default false,  -- evidence sufficient to sell
  check_available       boolean not null default false,  -- physically available to sell
  reviewer_notes        text,
  updated_by            uuid references security.admin_users,
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------- public catalog (approved only)
create table public_catalog.watches_public (
  public_watch_id   text primary key,                  -- opaque, not the inventory number
  slug              text not null unique,
  item_id           uuid not null unique references operations.inventory_items,  -- not exposed (column grants)
  brand             text not null default 'Franck Muller',
  collection        text,
  collection_confidence text not null,
  reference         text not null,
  title_en          text not null,
  title_ar          text not null,
  description_en    text not null,
  description_ar    text not null,
  specs             jsonb not null,
  evidence_tier     text not null,
  evidence_summary_en text not null,
  evidence_summary_ar text not null,
  image_key         text not null unique,              -- opaque media key
  is_available      boolean not null default true,
  published_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table public_catalog.offers_public (
  offer_id              uuid primary key default gen_random_uuid(),
  public_watch_id       text not null references public_catalog.watches_public on delete cascade,
  kind                  text not null check (kind in ('daily_drop')),
  currency              text not null default 'AED',
  price                 numeric(14,2) not null check (price > 0),
  reference_price       numeric(14,2) not null,
  reference_currency    text not null,
  reference_price_aed   numeric(14,2) not null,
  reference_evidence_url   text not null,
  reference_evidence_label text not null,
  terms_en              text not null,
  terms_ar              text not null,
  status                text not null default 'approved' check (status in ('approved','withdrawn','sold')),
  approved_at           timestamptz not null default now()
);
create unique index one_live_offer_per_watch on public_catalog.offers_public (public_watch_id, kind) where status = 'approved';

-- Media key -> restricted derivative directory; only resolvable for published watches.
create table catalog_staging.media_keys (
  image_key  text primary key,
  item_id    uuid not null unique references operations.inventory_items
);

-- RLS on (defence in depth). Only public_catalog gets read policies.
alter table operations.inventory_items enable row level security;
alter table pdz_commercial.watch_internal enable row level security;
alter table pdz_commercial.supplier_records enable row level security;
alter table pdz_commercial.purchase_costs enable row level security;
alter table pdz_commercial.price_rules enable row level security;
alter table pdz_commercial.fx_rates enable row level security;
alter table pdz_commercial.approval_history enable row level security;
alter table catalog_staging.watch_drafts enable row level security;
alter table catalog_staging.media_keys enable row level security;
alter table public_catalog.watches_public enable row level security;
alter table public_catalog.offers_public enable row level security;

create policy watches_public_read on public_catalog.watches_public for select
  to gw_web, gw_ai, gw_seo, gw_customer using (true);
create policy offers_public_read on public_catalog.offers_public for select
  to gw_web, gw_ai, gw_seo, gw_customer using (status in ('approved','sold'));
