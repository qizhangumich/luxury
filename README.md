# Gulf Watch Vault

A mobile-first, English/Arabic private watch club for the GCC: one genuine, evidenced **2.8 Daily Drop** per day at 20:00 Gulf time, a WhatsApp AI concierge, and human-confirmed sales. The first inventory is 336 Franck Muller pieces.

Built to the **MVP V5 security instruction**: confidential commercial data and *all* customer and appointment data live in a permission-enforced **Protected Data Zone**. The website, the SEO agent and the customer-facing AI never get unrestricted database access. The boundary is enforced in Postgres (roles, grants, RLS, definer functions) and by a closed tool gateway, not by prompts.

> Independent reseller. Not an authorised Franck Muller dealer. Franck Muller® is a trademark of its owner.

## What's in the box

| Area | Where |
|---|---|
| Database: schemas, roles, RLS, PDZ, Drop locking, AI gateway, back-office APIs, grants | `supabase/migrations/0001…0007` |
| PDF image extraction + provenance; unified studio image pool (background removal, framing, QA flags) | `scripts/extract_pdf_images.py`, `scripts/studio_images.py` → [docs/image-workflow.md](docs/image-workflow.md) |
| Workbook import + PDF cross-check + code-key decoding | `scripts/import_inventory.py` |
| Local seed (real API gates, synthetic customers) | `scripts/seed-local.ts` |
| Website (EN/AR, RTL, GCC currencies) | `app/[locale]/…`: `/`, `/daily-drop`, `/watches`, `/watches/[slug]`, `/my-reservations`, `/how-it-works`, `/privacy` |
| Back office (MFA, role-scoped, audited) | `/admin` (inventory & publication gate, visual QA, pricing, drops, CRM, privacy, security), `/admin/seo` |
| WhatsApp webhook, messaging gateway, Claude assistant, tool gateway | `app/api/whatsapp/webhook`, `lib/server/messaging/*`, `lib/server/ai/*` → [docs/ai-tool-contracts.md](docs/ai-tool-contracts.md) |
| Security acceptance tests (spec §12) | `tests/security/*`, `tests/unit/*` |
| Architecture, data flows, threat model | [docs/architecture.md](docs/architecture.md) |
| Keys, backups, access review, incident response | [docs/runbook.md](docs/runbook.md) |
| Status vs spec, backlog, go-live checklist | [docs/backlog-and-go-live.md](docs/backlog-and-go-live.md) |

## Restricted source material: never in this repository

`FM+336.pdf`, the master workbook, serial numbers, supplier prices, extracted originals and unapproved images are **restricted**. The scripts read them from a sibling directory and write outputs to `../gwv-restricted/` (outside the repo and the web root). `.gitignore` and `npm run check:restricted` (also in CI) block accidental commits. **This GitHub repository is public**: keep it that way only for code.

## Local development

Requirements: Node 22+, Python 3.10+ with `pymupdf pillow openpyxl`. No Docker needed: local dev and tests use **PGlite** (Postgres in WebAssembly) with the same migrations, roles and RLS as production.

```bash
npm install

# 1. Extract photos from the PDF (restricted output)
python -I scripts/extract_pdf_images.py --pdf "../FM+336.pdf" --out "../gwv-restricted/images"

# 2. Import + cross-check the 336 rows (restricted output)
python -I scripts/import_inventory.py --workbook "../Franck_Muller_Master_Workbook_v4.xlsx" \
  --manifest "../gwv-restricted/images/image_manifest.json" \
  --out "../gwv-restricted/inventory/inventory_restricted.json"

# 2b. Unified studio image pool: background removal, framing, QA flags (restricted output).
#     Needs: pip install "rembg[cpu]" pymatting opencv-python; downloads BiRefNet weights (~970 MB) once.
python -I scripts/studio_images.py --images "../gwv-restricted/images"

# 3. Seed the local database. --demo N pushes N watches through the real publication gates
#    with clearly-labelled LOCAL DEMO price evidence and creates a live Drop + synthetic members.
npm run db:seed -- --demo 12

npm run dev            # http://localhost:3000
npm test               # 51 security + unit tests
npm run typecheck
```

* Back office: `/admin`. Local test credentials are generated into `.data/dev-credentials.json` (gitignored). Current MFA codes: `npm run dev:totp`.
* Dev tools: `/dev` (404 in production). Sign in as a synthetic member, simulate WhatsApp messages through the real pipeline, view the dev outbox. Without `WHATSAPP_*` settings, OTP codes are shown on screen in development only.
* AI replies need `ANTHROPIC_API_KEY`; without it the assistant falls back to a human-handoff message.
* Stop `npm run dev` before re-seeding (PGlite is single-process). To reset: delete `.data/pglite`.

## Honesty rules built into the product

* A Drop price is 28% of a **verified reference retail price with a public evidence link**. Approvals that would breach the internal cost floor are rejected and the day is skipped. The PDF's supplier price is never labelled MSRP (demo data says so explicitly).
* Countdowns use real timestamps; Drop state is computed from real rows; there are no visitor counters or invented urgency.
* Specifications are decoded only from the brand's published reference-code key. Unknown tokens stay undecoded. Collection attribution shows its confidence. No condition, warranty, box/papers or "authorised" claims.
* Photos are real; derivatives never alter the watch; every image needs human QA before publication.

## Private preview (hosted)

Password-protected Vercel + Supabase deployment with demo data and synthetic customers only; customer sign-up is closed. Set-up and data handling: [docs/runbook.md §0](docs/runbook.md).

## Production

See [docs/runbook.md](docs/runbook.md): Supabase project, per-service DB logins (`DATABASE_URL_GW_*`), KMS-backed keys, separate AI worker deployment, media buckets, WhatsApp templates, monitoring. Go-live is gated by [docs/backlog-and-go-live.md](docs/backlog-and-go-live.md), including legal review in each GCC market. This codebase is an engineering implementation of the specification, not a certification of legal compliance.
