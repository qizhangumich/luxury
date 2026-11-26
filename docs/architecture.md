# Architecture, Protected Data Zone and threat model

Spec references: §4 (PDZ), §5 (permissions), §6 (booking/identity flow), §8 (controls), §9 (data model).

## 1. Components

```mermaid
flowchart LR
  subgraph Public["Public / Product Zone"]
    WEB["Next.js website<br/>(gw_web, gw_customer)"]
    MEDIA["/api/media<br/>approved derivatives only"]
    SEO["SEO agent<br/>(gw_seo)"]
  end
  subgraph AIZ["AI Interaction Zone"]
    WA["WhatsApp webhook<br/>signature-verified"]
    MSG["Messaging gateway<br/>(gw_messaging + PII key)"]
    AI["Claude assistant loop<br/>(tool dispatcher, gw_ai)"]
  end
  subgraph BO["Back office (MFA)"]
    CRM["CRM (gw_crm)"]
    INV["Inventory/Drops (gw_inventory)"]
    PRC["Pricing (gw_pricing)"]
    PRV["Privacy (gw_privacy)"]
  end
  subgraph DB["Postgres (Supabase)"]
    API["api_* / ai_gateway<br/>SECURITY DEFINER functions"]
    PC[("public_catalog")]
    OPS[("operations<br/>opaque ids + state")]
    PDZC[("pdz_customer<br/>encrypted PII")]
    PDZK[("pdz_commercial<br/>costs, serials")]
    SEC[("security<br/>audit, events")]
    SEOS[("seo<br/>aggregates")]
  end
  WEB --> API
  SEO --> API
  WA --> MSG --> API
  MSG -- "redacted text,<br/>opaque session" --> AI
  AI -- "8 enumerated tools" --> API
  CRM --> API
  INV --> API
  PRC --> API
  PRV --> API
  API --> PC & OPS & PDZC & PDZK & SEC & SEOS
  MEDIA -- "resolve_media(key)" --> API
```

* Every service connects as **its own database role** (`gw_*`). In production each is a separate LOGIN role/credential; locally (PGlite) each transaction runs `SET LOCAL ROLE`, so tests exercise the same grants.
* Service roles have **no table privileges** outside `public_catalog` (column-level grants exclude `item_id`). All other access goes through `SECURITY DEFINER` functions with `search_path=''` that validate the caller (customer session, admin MFA session + role, or conversation session) and write to `security.access_audit`.
* `supabase/migrations/0007_grants.sql` is the single place privileges are granted. `tests/security/privileges.test.ts` asserts the effective privilege matrix.

## 2. Data flows

### 2.1 Registration (spec §6)

```mermaid
sequenceDiagram
  participant U as Customer browser
  participant W as Web server (gw_customer)
  participant V as pdz_customer
  participant WA as WhatsApp
  U->>W: name, number, country, language, terms, (optional) marketing
  W->>W: validate, E.164, redact-check name, IP rate limit
  W->>W: encrypt(name), encrypt(number), HMAC lookup(number), HMAC(code)
  W->>V: api_customer.start_registration(...)  (per-number DB rate limit)
  V-->>W: challenge_id (opaque)
  W->>WA: OTP template to the number the user just typed
  U->>W: code
  W->>V: api_customer.verify_otp(challenge, HMAC(code), sha256(session))
  V-->>W: verified; session row stores only the hash
  W-->>U: httpOnly session cookie (random token)
```

Consents are an **append-only ledger**; participation terms never imply marketing consent.

### 2.2 WhatsApp conversation (spec §4.4, §7)

1. Meta webhook → `X-Hub-Signature-256` verified (HMAC, constant time), idempotent on message id.
2. Messaging gateway computes `HMAC(lookup_key, number)` → `api_messaging.open_conversation` → opaque, 30-minute **conversation session** (only for verified numbers).
3. Raw text is encrypted into `pdz_customer.conversation_archive` (retention placeholder 180 days, pending legal review).
4. Text is **redacted** (`lib/server/redact.ts`: cards (Luhn), IBAN, e-mail, phone, Emirates ID / Saudi ID, address fragments, 6-digit codes; Arabic-Indic digits normalised) before reaching Claude.
5. Claude sees: system prompt, redacted text, `sender_verified` flag. It never sees the phone number, name, customer id or session token.
6. Each `tool_use` → `dispatchTool` (closed allow-list, strict zod schema, re-redaction of free text) → `ai_gateway.*` as `gw_ai`, with the session hash injected server-side. The database re-checks ownership; denials are audited and raise a `security_events` row.
7. Reply → WhatsApp; outbound text archived encrypted.

### 2.3 Sale (spec §10)

Drop opens 20:00 Asia/Dubai (enforced by a CHECK constraint) → `claim_drop` locks the drop row and inserts a hold; the partial unique index `one_live_lock_per_item (item_id) where status in ('held','converted')` makes a second live hold or sale impossible even if application logic were bypassed → wait-list FIFO by claim time → expiry/decline promotes the next member (service template message) → sales rep issues a quotation (≥ approved offer, floor check returns a boolean only) → sales lead / finance confirms payment (fresh re-auth) → stock SOLD, offer withdrawn, order row created.

## 3. Trust boundaries (spec §5 table → implementation)

| Identity | Implementation |
|---|---|
| Anonymous visitor | `gw_web`: `public_catalog` approved columns, `api_public.*` (today's drop, media resolve, counters) |
| WhatsApp AI | `gw_ai`: 8 `ai_gateway.*` functions + `api_public.*`; no schema usage on vaults; identity only via conversation session |
| Authenticated customer | `gw_customer`: `api_customer.*`, every function derives the customer from `sha256(session)` |
| Sales rep | `gw_crm` + MFA session with `sales_rep`: assigned cases, masked contact; reveal = assignment + purpose + re-auth ≤10 min, audited |
| Inventory manager | `gw_inventory` + `inventory_manager`: staging drafts (no serials/costs), publication gate, drops |
| Finance / pricing | `gw_pricing` + `finance_manager`: cost view (re-auth ≤30 min, audited), price approvals with evidence |
| Privacy admin | `gw_privacy` + `privacy_admin`: lookup by keyed token, export/erase tied to an open request, re-auth |
| SEO agent | `gw_seo`: published catalog + aggregated counters, can only *propose* drafts |
| Security reviewer | `gw_admin_auth` overview + `gw_auditor` hash-chain verification |

No customer-facing component uses Supabase `service_role`; `anon`/`authenticated` are revoked from every application schema (PostgREST exposure).

## 4. Threat model (STRIDE, condensed)

| # | Threat | Vector | Control | Test |
|---|---|---|---|---|
| T1 | AI exfiltrates PII / costs | Prompt injection in chat, product text, tool output | Tools are the boundary: closed list, no SQL/export tool, `gw_ai` has no vault access; outputs contain approved fields only | `ai-gateway.test.ts` (unknown tools, smuggled args, output scan) |
| T2 | Customer reads others' records (IDOR) | Change reservation id | Ownership in SQL; identical empty answer for "not yours" and "missing" | `privileges.test.ts` ownership, AI ownership |
| T3 | Double sale | Concurrent claims / bypass | Row lock + partial unique index | concurrency test + direct-insert test |
| T4 | Leaked service credential | Stolen `gw_crm` secret | Privileged functions also require a valid MFA admin session hash + role in DB | role tests |
| T5 | Insider bulk reveal | Rep reveals many contacts | Assignment-only, purpose, re-auth, audit, `bulk_reveal` alert (>20/h) | reveal test |
| T6 | Audit tampering / lost denials | Update/delete audit rows; rollback on raise | Append-only trigger, hash chain, denials recorded out-of-band via `api_admin.record_denied` | audit test |
| T7 | Phone enumeration | Hash of phone | HMAC with separate key; rate limits per lookup token | crypto unit test |
| T8 | Marketing after opt-out | Queued sends | Suppression on withdrawal + re-check at send time; STOP keyword | consent test |
| T9 | Source material leak | Serving PDF / unapproved images | Restricted media root outside web root; DB-resolved opaque keys; `.gitignore` + CI guard | manual probe + `check:restricted` |
| T10 | Misleading offers | Fake MSRP, fake urgency | Evidence URL+label required, floor check, real timestamps, CHECK on 20:00 | publication gate test |
| T11 | Webhook spoofing | Forged Meta callbacks | HMAC signature, constant-time compare, idempotency | — (needs live Meta test) |
| T12 | XSS/CSRF/clickjacking | Injected content, cross-site posts | React escaping, JSON-LD `<` escaping, strict CSP, `frame-ancestors 'none'`, server actions (Origin check), SameSite cookies | header probe |

Residual risks are tracked in [backlog-and-go-live.md](backlog-and-go-live.md).
