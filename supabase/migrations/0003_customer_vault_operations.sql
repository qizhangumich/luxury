-- Gulf Watch Vault — 0003 Customer Privacy Vault + operations domain.
-- Spec §4.1, §6, §9, §10. All personal fields are application-encrypted
-- (AES-256-GCM, *_ct columns); the database never holds the keys.
-- Phone search uses a keyed HMAC lookup token (not a plain hash, spec §4.1).

-- ---------------------------------------------------------------- Customer Privacy Vault
create table pdz_customer.customer_identity (
  customer_id         uuid primary key default gen_random_uuid(),
  name_ct             bytea,                -- encrypted; null after erasure
  preferred_language  text not null default 'en' check (preferred_language in ('en','ar')),
  region              text not null check (region in ('AE','SA','QA','KW','BH','OM')),
  created_at          timestamptz not null default now(),
  erased_at           timestamptz
);

create table pdz_customer.contact_methods (
  customer_id     uuid primary key references pdz_customer.customer_identity,
  kind            text not null default 'whatsapp' check (kind = 'whatsapp'),
  phone_ct        bytea,                    -- encrypted E.164
  phone_lookup    bytea unique,             -- HMAC-SHA256(key_lookup, E.164)
  phone_last4     text,                     -- masked display for assigned staff
  verified_at     timestamptz,
  verified_via    text check (verified_via in ('whatsapp_otp','whatsapp_inbound'))
);

create table pdz_customer.otp_challenges (
  challenge_id   uuid primary key default gen_random_uuid(),
  customer_id    uuid not null references pdz_customer.customer_identity,
  code_hash      bytea not null,            -- HMAC of code; code never stored
  expires_at     timestamptz not null,
  attempts       int not null default 0,
  consumed_at    timestamptz,
  created_at     timestamptz not null default now()
);

-- Append-only consent ledger (spec §6.5, §6.9). Current state = latest row per purpose.
create table pdz_customer.consents (
  consent_id      bigint generated always as identity primary key,
  customer_id     uuid not null references pdz_customer.customer_identity,
  purpose         text not null check (purpose in ('marketing_whatsapp','drop_terms','privacy_notice')),
  granted         boolean not null,
  notice_version  text not null,
  source          text not null,            -- 'web_form','whatsapp_reply','privacy_request',...
  recorded_at     timestamptz not null default now()
);
create index on pdz_customer.consents (customer_id, purpose, recorded_at desc);
create trigger consents_append_only before update or delete on pdz_customer.consents
  for each row execute function security.forbid_mutation();

create function pdz_customer.has_consent(p_customer uuid, p_purpose text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select granted from pdz_customer.consents
                   where customer_id = p_customer and purpose = p_purpose
                   order by recorded_at desc, consent_id desc limit 1), false);
$$;

create table pdz_customer.delivery_addresses (
  address_id   uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references pdz_customer.customer_identity,
  address_ct   bytea not null,
  created_at   timestamptz not null default now()
);

create table pdz_customer.conversation_archive (
  message_id     uuid primary key default gen_random_uuid(),
  customer_id    uuid not null references pdz_customer.customer_identity,
  channel        text not null check (channel in ('whatsapp','web')),
  direction      text not null check (direction in ('inbound','outbound')),
  author         text not null check (author in ('customer','ai','human','system')),
  body_ct        bytea,                     -- encrypted raw text (only where retention is necessary)
  created_at     timestamptz not null default now(),
  retain_until   timestamptz not null
);

create table pdz_customer.customer_order_links (
  order_id               uuid primary key,
  customer_id            uuid not null references pdz_customer.customer_identity,
  payment_reference_ct   bytea,
  delivery_address_id    uuid references pdz_customer.delivery_addresses,
  created_at             timestamptz not null default now()
);

-- ---------------------------------------------------------------- operations (opaque IDs + state)
create table operations.customer_sessions (
  session_hash  bytea primary key,          -- sha256(token)
  customer_id   uuid not null,              -- opaque, no FK into vault from ops domain by design
  channel       text not null check (channel in ('web','whatsapp')),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked       boolean not null default false
);

create table operations.customer_status (       -- non-PII flags mirrored for eligibility checks
  customer_id   uuid primary key,
  verified      boolean not null default false,
  language      text not null default 'en',
  blocked       boolean not null default false,
  updated_at    timestamptz not null default now()
);

create table operations.daily_drops (
  drop_id          uuid primary key default gen_random_uuid(),
  drop_date        date not null unique,                     -- one Drop per day (spec §1, §10)
  public_watch_id  text not null references public_catalog.watches_public,
  item_id          uuid not null references operations.inventory_items,
  offer_id         uuid not null references public_catalog.offers_public,
  opens_at         timestamptz not null,
  closes_at        timestamptz not null,
  hold_minutes     int not null default 30 check (hold_minutes between 5 and 240),
  status           text not null default 'scheduled'
                   check (status in ('scheduled','cancelled','sold','closed')),
  approved_by      uuid references security.admin_users,
  created_at       timestamptz not null default now(),
  check (opens_at = ((drop_date + time '20:00') at time zone 'Asia/Dubai')),
  check (closes_at > opens_at)
);
-- a physical watch can only be in one non-cancelled drop
create unique index one_drop_per_item on operations.daily_drops (item_id) where status in ('scheduled','sold');

create table operations.drop_entries (
  entry_id        uuid primary key default gen_random_uuid(),
  drop_id         uuid not null references operations.daily_drops,
  customer_id     uuid not null,
  registered_at   timestamptz not null default now(),
  status          text not null default 'registered'
                  check (status in ('registered','waitlisted','held','declined','expired','won','closed')),
  claimed_at      timestamptz,
  queue_position  int,
  unique (drop_id, customer_id)
);

create table operations.inventory_locks (
  lock_id      uuid primary key default gen_random_uuid(),
  item_id      uuid not null references operations.inventory_items,
  drop_id      uuid references operations.daily_drops,
  customer_id  uuid not null,
  entry_id     uuid references operations.drop_entries,
  status       text not null check (status in ('held','released','expired','converted')),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null
);
-- THE double-sell guard (spec §9, §12): at most one live hold or sale per physical watch.
create unique index one_live_lock_per_item on operations.inventory_locks (item_id)
  where status in ('held','converted');

create table operations.reservations (
  reservation_id   uuid primary key default gen_random_uuid(),
  customer_id      uuid not null,
  item_id          uuid not null references operations.inventory_items,
  public_watch_id  text not null,
  drop_id          uuid references operations.daily_drops,
  lock_id          uuid not null references operations.inventory_locks,
  status           text not null default 'held'
                   check (status in ('held','quoted','payment_pending','paid','shipped','delivered',
                                     'declined','expired','cancelled')),
  quoted_price_aed numeric(14,2),
  quote_expires_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index on operations.reservations (customer_id);

create table operations.order_status (
  order_id         uuid primary key default gen_random_uuid(),
  reservation_id   uuid not null unique references operations.reservations,
  status           text not null check (status in ('paid','preparing','shipped','in_customs','delivered','returned')),
  delivery_estimate text not null default 'Ships from Hong Kong; typically about 7 days, subject to logistics and customs.',
  updated_at       timestamptz not null default now()
);

create table operations.inquiries (
  inquiry_id        uuid primary key default gen_random_uuid(),
  customer_id       uuid not null,
  public_watch_id   text,
  channel           text not null check (channel in ('web','whatsapp')),
  summary_redacted  text not null check (length(summary_redacted) <= 1000),
  status            text not null default 'open' check (status in ('open','handled','closed')),
  created_at        timestamptz not null default now()
);

create table operations.crm_cases (
  case_id            uuid primary key default gen_random_uuid(),
  customer_id        uuid not null,
  kind               text not null check (kind in ('handoff','inquiry','drop_hold','privacy','complaint')),
  reason_code        text not null,
  summary_redacted   text check (length(summary_redacted) <= 1000),
  public_watch_id    text,
  reservation_id     uuid references operations.reservations,
  status             text not null default 'open' check (status in ('open','assigned','waiting_customer','closed')),
  assigned_admin_id  uuid references security.admin_users,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index on operations.crm_cases (assigned_admin_id, status);

create table operations.message_templates (
  template_id  text primary key,
  purpose      text not null check (purpose in ('service','marketing','authentication')),
  body_en      text not null,
  body_ar      text not null,
  approved     boolean not null default false,
  ai_allowed   boolean not null default false     -- may the AI gateway enqueue it?
);
insert into operations.message_templates values
  ('otp_code', 'authentication', 'Your Gulf Watch Vault verification code is {{code}}. It expires in 10 minutes.',
   'رمز التحقق الخاص بك في Gulf Watch Vault هو {{code}}. تنتهي صلاحيته خلال 10 دقائق.', true, false),
  ('drop_reminder', 'marketing', 'Tonight''s Daily Drop opens at 20:00 Gulf time. Reply STOP to opt out.',
   'يفتح عرض اليوم الساعة 20:00 بتوقيت الخليج. أرسل STOP لإلغاء الاشتراك.', true, false),
  ('drop_hold_offered', 'service', 'A hold is now reserved for you on today''s Daily Drop. It expires at {{expires}}.',
   'تم حجز عرض اليوم لك مؤقتاً. ينتهي الحجز في {{expires}}.', true, false),
  ('handoff_ack', 'service', 'Thank you. A member of our team will continue this conversation shortly.',
   'شكراً لك. سيتابع أحد أعضاء فريقنا هذه المحادثة قريباً.', true, true),
  ('inquiry_ack', 'service', 'We have recorded your inquiry. A representative will confirm details with you.',
   'تم تسجيل استفسارك. سيؤكد معك أحد ممثلينا التفاصيل.', true, true),
  ('secure_form_link', 'service', 'For your privacy, please share delivery or payment details only through our secure form: {{link}}',
   'حفاظاً على خصوصيتك، يرجى مشاركة تفاصيل التوصيل أو الدفع فقط عبر نموذجنا الآمن: {{link}}', true, true);

create table operations.outbound_messages (
  message_id    uuid primary key default gen_random_uuid(),
  customer_id   uuid not null,
  template_id   text not null references operations.message_templates,
  params        jsonb not null default '{}'::jsonb,     -- never PII (codes are hashed elsewhere)
  status        text not null default 'queued' check (status in ('queued','sending','sent','suppressed','failed')),
  enqueued_by   text not null,                          -- 'ai' | 'system' | 'admin:<uuid>'
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  error_code    text
);

alter table pdz_customer.customer_identity enable row level security;
alter table pdz_customer.contact_methods enable row level security;
alter table pdz_customer.otp_challenges enable row level security;
alter table pdz_customer.consents enable row level security;
alter table pdz_customer.delivery_addresses enable row level security;
alter table pdz_customer.conversation_archive enable row level security;
alter table pdz_customer.customer_order_links enable row level security;
alter table operations.customer_sessions enable row level security;
alter table operations.customer_status enable row level security;
alter table operations.daily_drops enable row level security;
alter table operations.drop_entries enable row level security;
alter table operations.inventory_locks enable row level security;
alter table operations.reservations enable row level security;
alter table operations.order_status enable row level security;
alter table operations.inquiries enable row level security;
alter table operations.crm_cases enable row level security;
alter table operations.message_templates enable row level security;
alter table operations.outbound_messages enable row level security;

-- ---------------------------------------------------------------- SEO domain (no PII)
create table seo.page_metrics (
  day     date not null,
  path    text not null check (path !~ '[?#]' and length(path) <= 200),
  event   text not null,
  count   bigint not null default 0,
  primary key (day, path, event)
);
create table seo.keyword_research (
  keyword_id  bigint generated always as identity primary key,
  keyword     text not null,
  locale      text not null check (locale in ('en','ar')),
  country     text check (country in ('AE','SA','QA','KW','BH','OM')),
  notes       text,
  created_at  timestamptz not null default now()
);
create table seo.draft_queue (
  draft_id         uuid primary key default gen_random_uuid(),
  public_watch_id  text references public_catalog.watches_public on delete cascade,
  field            text not null check (field in ('title_en','title_ar','description_en','description_ar')),
  current_value    text,
  proposed_value   text not null check (length(proposed_value) <= 4000),
  rationale        text,
  validation       jsonb not null default '{}'::jsonb,
  status           text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_by       text not null default 'seo_agent',
  reviewed_by      uuid references security.admin_users,
  reviewed_at      timestamptz,
  created_at       timestamptz not null default now()
);
alter table seo.page_metrics enable row level security;
alter table seo.keyword_research enable row level security;
alter table seo.draft_queue enable row level security;
