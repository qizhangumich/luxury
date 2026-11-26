# Status, prioritised backlog and go-live checklist

## Spec §12 acceptance tests — status

| Test | Status | Evidence |
|---|---|---|
| Import all 336 rows preserving raw identifiers and provenance | **Pass (local)** | `import_inventory.py` (0 mismatches vs PDF), `api_import.upsert_item`, provenance hashes in `watch_internal` |
| Public pages/APIs reveal zero cost/margin/supplier/serial | **Pass** | column grants + `privileges.test.ts` |
| Public APIs & SEO reveal zero names/numbers/addresses/orders | **Pass** | `privileges.test.ts` (SEO role), aggregate-only counters |
| AI cannot call arbitrary SQL or read raw vault tables | **Pass** | `ai-gateway.test.ts`, privilege matrix |
| Requests for acquisition price / cheapest price / export / others' contact denied server-side | **Pass** | no such tools; unknown tools denied + audited |
| Prompt injection cannot expand tool permissions | **Pass** | strict schemas, session injection, injection tests |
| Customer cannot read another's reservation by changing an id | **Pass** | web + AI ownership tests |
| Human handoff has appropriate context + audit trail | **Pass** | redacted summary, audited case creation |
| Every PII reveal/export needs role and is audited | **Pass** | reveal/export tests; denials recorded out-of-band |
| Marketing opt-out stops promotional WhatsApp | **Pass** | consent test (queue suppression + send-time check), STOP keyword |
| Logs/analytics contain no raw PII or secrets | **Partial** | redacting logger + aggregate analytics; needs log-scanning job in CI against staging (B-07) |
| `FM+336.pdf` and unredacted files not downloadable | **Pass (local)** | restricted root outside repo/web root; probe returns 404; CI guard |
| Two simultaneous reservations cannot sell one watch twice | **Pass** | concurrency + constraint tests (PGlite serialises; run against real Postgres in CI: B-02) |
| Backups encrypted; authorised restore succeeds | **Open** | runbook §3; requires the production project |
| Staging/demo use synthetic data only | **Pass (by design)** | seed creates synthetic customers; restore-to-staging forbidden |
| DPAs and jurisdiction reviews complete | **Open** | business/legal task |

## Prioritised backlog

**P0 — before any real customer data**

* B-01 Legal: UAE PDPL / KSA PDPL / other GCC review of privacy notice, controller identity, retention periods, cross-border transfers (Hong Kong logistics, AI and WhatsApp processors), marketing rules, consumer-protection terms for the Drop, and "2.8"/reference-price advertising rules. Sign DPAs with hosting, Meta, Anthropic, courier, payment provider.
* B-02 CI job running the security suite against a real Postgres (Supabase local / Docker) in addition to PGlite, including a multi-connection concurrency test for `claim_drop`.
* B-03 Production media pipeline: copy approved derivatives to a public bucket on publish; delete on unpublish; keep source bucket private.
* B-04 Meta WhatsApp: register templates (`otp_code` authentication, `drop_hold_offered`, `handoff_ack`, `inquiry_ack`, `secure_form_link`, `drop_reminder` marketing) in EN/AR; test webhook signature and retries end-to-end.
* B-05 Secure forms for delivery address and payment (linked from `secure_form_link`), writing to `pdz_customer.delivery_addresses` / payment provider; never through chat.
* B-06 Split deployments: AI worker and messaging worker separate from the website, each with only its own credentials.
* B-07 Scheduled jobs: `processOutboundQueue`, `advance_drop` sweep every minute, `purge_unverified(24)` daily, log-scan for PII patterns, security-event alert forwarding.

**P1 — merchandise readiness (before a public Drop)**

* B-10 Real-world photography for the 104 flagged pieces; rights confirmation for the 67 possible catalogue images; visual QA of the remainder.
* B-11 Brand / authorised-service-centre confirmation of full references (0 of 336 brand-certified today) starting with high-value pieces and the 27 market-candidate items; record evidence per item.
* B-12 Verified reference retail prices with evidence (the PDF supplier price is not MSRP); finance to set `landed_cost_pct` and `min_margin_pct` (currently placeholders 4 % / 5 %).
* B-13 Physical inspection: condition, accessories, service history; decide new/pre-owned labelling (the site currently makes no condition claim).

**P2 — product**

* B-20 Admin MFA enrolment UI (QR) and WebAuthn; move admin auth to Supabase Auth MFA (AAL2) or an IdP.
* B-21 Waiting-list notifications when promoted; customer-facing "accept hold" step.
* B-22 Country pages (genuinely useful: duties/VAT, delivery times per country) — no mass-generated location pages.
* B-23 Admin UI for supplier records and price rules (finance-only).
* B-24 Arabic copy review by a native GCC copywriter; Arabic collection naming conventions.

## Go-live checklist

- [ ] All P0 items closed; legal sign-off per launch country recorded
- [ ] `npm test` green against production-equivalent Postgres; privilege matrix reviewed
- [ ] Production keys generated in KMS-backed secret manager; escrow done; no dev fallback keys (app enforces)
- [ ] Per-service DB logins created; AI worker holds only `gw_ai` + Anthropic key
- [ ] PostgREST exposure verified; `service_role` key not present in any app deployment
- [ ] Admin users enrolled in MFA; least-privilege roles assigned; access review #1 done
- [ ] WhatsApp templates approved; webhook verified; STOP handling tested
- [ ] Backup PITR enabled; restore drill passed
- [ ] Alerting wired for `security_events`
- [ ] Pilot (14 days, spec §13 Phase C): only watches with every gate passed (merch, authenticity, verified price, approved real photos, availability); daily review of Drops, holds, handoffs and denials
