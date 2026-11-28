# Operations runbook

Spec §8. Owner: security lead. Review quarterly and after every incident.

## 0. Private preview (hosted, demo data only)

A password-protected copy of the site for partners and internal review. It is **not** a launch: no real customers, no sales.

* `GWV_ENV=preview`: real keys are required (no derived dev keys), `/dev` and on-screen sign-up codes are off, cookies are `Secure`, HSTS is on, search engines are blocked and the demo banner stays visible. **Customer sign-up is closed**, so no real names or phone numbers are collected.
* `PREVIEW_PASSWORD`: `proxy.ts` gates every request, including photos. Page visits without access go to `/preview-login`, a bilingual password form that sets an HttpOnly, Secure cookie for 30 days (an HMAC of a fixed label keyed by the password, so changing the password signs everyone out). Other requests get 401. HTTP Basic credentials with the password (any user name) are still accepted for scripts. The form exists because many phone and in-app browsers (WhatsApp, Instagram) never show a Basic-auth prompt.
* Data: `npm run db:seed:preview` (from the operator's machine) applies the migrations to the Supabase project, creates one login role per service and seeds the same demo as local: inventory **without serial numbers**, synthetic customers, demo watches through the real publication gates. It then uploads the approved derivatives of published watches to the public bucket `gwv-media` as `<opaque key>/<variant>.webp`, and writes the deployment variables to `.data/preview-env.json`. Inputs come from `.env.preview.local`: the session-pooler owner URL, the project URL and the service-role key, which is used only by this script for the upload and is never deployed. Secrets go to `.data/preview-secrets.json`; nothing secret is printed.
* Back-office test accounts for the preview are written to `.data/preview-credentials.json`.
* The deployment receives only the `DATABASE_URL_GW_*` service URLs (transaction pooler), the three keys, `PREVIEW_PASSWORD`, `GWV_MEDIA_BASE_URL`, `GWV_ENV` and `GWV_DB_DRIVER`, plus `GWV_SITE_URL` (the preview's own address, for canonical links and the sitemap). It gets no owner URL and no `service_role` key.
* Hosting: Vercel project `gulf-watch-vault`, functions in `hnd1` (Tokyo, next to the Supabase project; see `vercel.json`). It is **not** connected to the GitHub repository: deploy from the operator's machine with `npx vercel deploy --prod`, so a push can never publish a build without the password gate. Pass env values to `vercel env add` from Node or a file, not a PowerShell pipe (PowerShell adds a byte-order mark and a newline).
* Demo price evidence on the preview is labelled "PREVIEW DEMO ONLY … not a verified MSRP" (locally "LOCAL DEMO ONLY").

## 1. Deployment topology (Supabase + Next.js host)

1. Create a Supabase project in the region chosen after legal review of cross-border transfer (spec §8.9/§8.12).
2. Apply migrations with the Supabase CLI (`supabase db push`) as the migration owner. Do **not** expose the application schemas through PostgREST (Settings → API → exposed schemas: leave only `public`/`graphql_public`; migration 0007 also revokes `anon`/`authenticated`).
3. Create one LOGIN role per service, each a member of exactly one group role:

   ```sql
   create role gwv_web_login login password '<from secret manager>' in role gw_web;
   create role gwv_customer_login login password '...' in role gw_customer;
   -- likewise: gw_ai, gw_messaging, gw_admin_auth, gw_crm, gw_inventory, gw_pricing, gw_privacy, gw_seo, gw_import, gw_auditor
   ```

   Provide each as `DATABASE_URL_GW_<ROLE>` only to the deployment that needs it. The AI worker should run as a **separate deployment** holding only `DATABASE_URL_GW_AI` and the Anthropic key — never the PII keys or other DB URLs.
4. Set `GWV_ENV=production`, `GWV_DB_DRIVER=postgres`, `GWV_SITE_URL`, keys (below), WhatsApp settings. The app refuses to start key-dependent paths without keys in production.
5. Media: create a private bucket for source images and a public bucket for approved derivatives; publication copies the three derivatives to the public bucket (backlog item B-03). Until then, `/api/media` serves from `GWV_MEDIA_ROOT` on the server.

## 2. Keys and secrets

| Secret | Purpose | Holder | Rotation |
|---|---|---|---|
| `PII_ENC_KEY` (32 B) | AES-256-GCM field encryption (names, numbers, addresses, messages, TOTP secrets) | customer web, messaging, CRM, privacy | yearly or on suspicion; version byte supports re-encryption job |
| `PII_LOOKUP_KEY` (32 B) | HMAC lookup token for phone search | customer web, messaging, privacy | rotation requires re-tokenising `contact_methods.phone_lookup` |
| `OTP_HMAC_KEY` (32 B) | OTP code hashing | customer web | any time (in-flight codes invalidated) |
| DB role passwords | per-service | that service only | 90 days |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Meta Cloud API | messaging | per Meta policy |
| `ANTHROPIC_API_KEY` | Claude | AI worker, SEO agent | 90 days |

* Store in a secret manager backed by KMS (envelope encryption). Never in the repo, browser bundles or prompts.
* Generate: `openssl rand -base64 32`.
* Key recovery: keep an offline, split (2-of-3) escrow of `PII_ENC_KEY` and `PII_LOOKUP_KEY`; losing them makes vault data unrecoverable (which is also how erasure by crypto-shredding works per record).

## 3. Backups and restore

* Enable Supabase PITR (encrypted at rest). Backups inherit the vault encryption: PII columns stay ciphertext inside backups.
* Monthly **restore drill** into an isolated project with no application credentials; verify: migrations table, row counts, `security.verify_audit_chain()` = ok, one sample decrypt with escrowed key in a controlled session. Record date, operator, result in the security log.
* Erasure in backups: crypto-shredded fields cannot be restored to plaintext without the record's ciphertext; document backup retention (≤ 35 days suggested) in the privacy notice after legal review.
* Never restore production into staging/dev (spec §8.8). Dev/test use `npm run db:seed` synthetic data only.

## 4. Access review (monthly)

1. Export `security.admin_users` roles; confirm each with the line manager; disable leavers same day (`disabled = true`, revoke sessions).
2. Review `security.access_audit` for `reveal_contact`, `view_cost`, `privacy_export`, `price_approval` by actor; investigate outliers.
3. Confirm effective DB privileges: run `npm test` (privilege matrix) against a staging copy with the production migrations.
4. Rotate any credential not rotated within policy.

## 5. Monitoring and incident response

Alert sources: `security.security_events` (kinds: `ai_tool_denied`, `bulk_reveal`, `admin_denied`, `admin_session_invalid`, `failed_login`, `otp_max_attempts`, `otp_rate_limited`, `pii_export`, `reveal_denied`), plus host/DB logs. Suggested thresholds: any `high`; >20 `ai_tool_denied`/hour; >5 `admin_denied`/hour per admin; any `pii_export` outside business hours.

**Playbook**

1. *Detect & triage* (≤1 h): classify severity; open an incident record.
2. *Contain*: revoke admin sessions (`update security.admin_sessions set revoked = true`), rotate affected DB role passwords / API tokens, disable the AI worker (customers still reach humans), block suspicious numbers (`operations.customer_status.blocked`).
3. *Investigate*: audit trail (hash chain verified first), DB logs, provider logs. Determine data categories and number of data subjects.
4. *Assess notification duty* with counsel per jurisdiction (UAE PDPL, KSA PDPL — KSA requires notification to SDAIA within 72 hours for qualifying breaches; confirm current rules at the time).
5. *Recover*: patch, restore if needed, re-enable services, add a regression test.
6. *Post-incident review* within 10 days.

## 6. Logging policy

Application logs (`lib/server/log.ts`) carry event names, opaque ids and error *codes* only; keys matching token/secret/phone/name/address/body/message/text/code are dropped and string values pass through redaction. Never log request bodies, DB rows or provider payloads. Analytics are first-party aggregate counters (`seo.page_metrics`) with no identifiers.
