/**
 * Local development seed. NEVER run against production (refuses when GWV_ENV=production).
 *
 *   npm run db:seed -- [--inventory ../gwv-restricted/inventory/inventory_restricted.json] [--demo 12]
 *
 * 1. Applies migrations to the local PGlite database (.data/pglite).
 * 2. Imports all inventory rows through api_import.upsert_item (gw_import role).
 * 3. Creates local test back-office users (password + TOTP) -> .data/dev-credentials.json (gitignored).
 * 4. Creates SYNTHETIC customers only (spec §8.8: no real PII outside production).
 * 5. --demo N: runs N watches through the real publication gates with clearly-labelled
 *    LOCAL DEMO price evidence (supplier list price is NOT a verified MSRP), and schedules Drops.
 *    Stop `npm run dev` first: PGlite is single-process.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createPgliteDb } from '../lib/server/db';
import { env } from '../lib/server/env';
import { encrypt, hashPassword, newToken, newTotpSecret, otpHash, phoneLookup } from '../lib/server/crypto';
import { factualDescription, factualTitle, EVIDENCE_TIER_LABEL, type Specs } from '../lib/specs';

if (env.isProduction) throw new Error('seed-local refuses to run in production');

const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : dflt;
};
const inventoryPath = path.resolve(arg('inventory', '../gwv-restricted/inventory/inventory_restricted.json')!);
const demoCount = Number(arg('demo', '0'));

interface Item {
  inventory_no: number; model_ref: string; serial: string | null; source_retail_hkd: number; source_pdf_page: number;
  collection_en: string | null; collection_confidence: string; evidence_tier: string; evidence_grade_en: string;
  evidence_urls: string[]; image_flags: string[]; image: { sha256: string } | null; decoded: Record<string, unknown>;
  [k: string]: unknown;
}

async function main() {
  const d = await createPgliteDb(env.pgliteDir);
  console.log(`database: ${env.pgliteDir}`);

  // ------------------------------------------------------------ 2. inventory import
  if (!existsSync(inventoryPath)) {
    console.warn(`inventory file not found (${inventoryPath}); run scripts/import_inventory.py first. Skipping import.`);
  } else {
    const inv = JSON.parse(readFileSync(inventoryPath, 'utf8'));
    const discount = inv.commercial_parameters.purchase_discount_of_source_price;
    let n = 0;
    for (const it of inv.items as Item[]) {
      const { basis, ...specGroups } = it.decoded as Record<string, unknown>;
      const specs = { ...specGroups, basis };
      const summary = `${it.evidence_grade_en}. Full reference not yet brand-certified for this piece.`;
      await d.as('gw_import', (q) => q.query(
        'select api_import.upsert_item($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)',
        [it.inventory_no, it.model_ref, it.serial, it.source_retail_hkd, it.source_pdf_page, it.image?.sha256 ?? null,
          JSON.stringify({ workbook_sha256: inv.workbook_sha256, pdf_sha256: inv.source_pdf_sha256, imported_at: new Date().toISOString() }),
          JSON.stringify({ grade_raw: it.evidence_grade_raw, method: it.verification_method_raw, limits: it.verification_limits_raw,
            next: it.next_check_raw, market_candidates: it.market_candidates, external: it.external_reference }),
          discount, it.collection_en, it.collection_confidence, JSON.stringify(specs), it.evidence_tier, summary,
          it.evidence_urls.filter((u) => u.startsWith('https://')), it.image_flags,
          `derivatives/${String(it.inventory_no).padStart(3, '0')}`],
      ));
      n++;
    }
    await d.as('gw_import', (q) => q.query('select api_import.finish_run($1, $2)', [n, JSON.stringify({ workbook: inv.workbook_sha256, pdf: inv.source_pdf_sha256 })]));
    console.log(`imported ${n} inventory rows`);
  }

  // ------------------------------------------------------------ 3. local test staff
  const credPath = path.resolve('.data/dev-credentials.json');
  mkdirSync(path.dirname(credPath), { recursive: true });
  const creds: Record<string, { password: string; totp_secret: string; roles: string[] }> =
    existsSync(credPath) ? JSON.parse(readFileSync(credPath, 'utf8')).users ?? {} : {};
  const staff: Array<[string, string, string[]]> = [
    ['owner@gwv.local', 'Local Owner', ['owner']],
    ['sales@gwv.local', 'Local Sales Rep', ['sales_rep']],
  ];
  for (const [email, name, roles] of staff) {
    const existing = await d.owner((q) => q.query('select 1 from security.admin_users where email = $1', [email]));
    if (existing.length && creds[email]) continue;
    const password = newToken().token.slice(0, 20);
    const secret = newTotpSecret();
    const pwHash = await hashPassword(password);
    await d.owner((q) => q.query(
      `insert into security.admin_users (email, display_name, roles, password_hash, totp_secret_ct, mfa_enrolled)
       values ($1,$2,$3,$4,$5,true)
       on conflict (email) do update set password_hash = excluded.password_hash, totp_secret_ct = excluded.totp_secret_ct,
         roles = excluded.roles, mfa_enrolled = true`,
      [email, name, roles, pwHash, encrypt(secret)]));
    creds[email] = { password, totp_secret: secret, roles };
  }
  writeFileSync(credPath, JSON.stringify({
    note: 'LOCAL TEST CREDENTIALS ONLY. Generated by scripts/seed-local.ts. Get a current TOTP code with `npm run dev:totp`.',
    users: creds,
  }, null, 2));
  console.log(`test staff credentials -> ${credPath}`);

  // ------------------------------------------------------------ 4. synthetic customers
  const synthetic = [
    { name: 'Demo Member One', phone: '+971500000001', region: 'AE', lang: 'en' },
    { name: 'Demo Member Two', phone: '+966500000002', region: 'SA', lang: 'ar' },
    { name: 'Demo Member Three', phone: '+97455000003', region: 'QA', lang: 'en' },
  ];
  const customerIds: string[] = [];
  for (const c of synthetic) {
    const code = '000000';
    const [{ id }] = await d.as('gw_customer', (q) => q.query<{ id: string }>(
      'select api_customer.start_registration($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
      [phoneLookup(c.phone), encrypt(c.phone), c.phone.slice(-4), encrypt(c.name), c.lang, c.region, c.lang === 'en', 'synthetic', otpHash('otp', code)]));
    const [{ cid }] = await d.as('gw_customer', (q) => q.query<{ cid: string }>(
      'select api_customer.verify_otp($1, $2, $3) as cid', [id, otpHash('otp', code), newToken().hash]));
    customerIds.push(cid);
  }
  console.log(`synthetic customers: ${customerIds.length} (phones +9715000000xx etc. are fictitious)`);

  if (demoCount > 0) await demo(d, demoCount, customerIds);
  console.log('done.');
}

async function demo(d: Awaited<ReturnType<typeof createPgliteDb>>, count: number, customerIds: string[]) {
  // An owner MFA session created directly (local only) so the real API gates are exercised.
  const { hash } = newToken();
  await d.owner((q) => q.query(
    `insert into security.admin_sessions (session_hash, admin_id, aal, expires_at)
     select $1, admin_id, 'mfa', now() + interval '1 hour' from security.admin_users where email = 'owner@gwv.local'`, [hash]));

  const candidates = await d.owner((q) => q.query<{ item_id: string; reference: string; collection_en: string | null; specs: Specs;
    evidence_tier: string; evidence_urls: string[]; source_retail_hkd: string }>(
    `select d.item_id, d.reference, d.collection_en, d.specs, d.evidence_tier, d.evidence_urls, wi.source_retail_hkd
     from catalog_staging.watch_drafts d join pdz_commercial.watch_internal wi using (item_id)
     left join public_catalog.watches_public w using (item_id)
     where w.item_id is null and d.image_qa = 'pending' and d.evidence_tier in ('A','B')
       and cardinality(d.evidence_urls) > 0 and wi.source_retail_hkd > 0
     order by wi.source_retail_hkd desc`));
  const seen = new Set<string>();
  const picked = candidates.filter((c) => (seen.has(c.reference) ? false : (seen.add(c.reference), true))).slice(0, count);

  const published: string[] = [];
  for (const c of picked) {
    await d.as('gw_inventory', (q) => q.query('select api_inventory.update_checks($1,$2,$3,$4,$5,$6,$7)',
      [hash, c.item_id, true, true, true, 'approved', 'LOCAL DEMO: checks set by seed script, not a real review']));
    const [appr] = await d.as('gw_pricing', (q) => q.query<{ status: string }>(
      'select * from api_pricing.approve_reference_price($1,$2,$3,$4,$5,$6,$7)',
      [hash, c.item_id, c.source_retail_hkd, 'HKD', c.evidence_urls[0],
        'LOCAL DEMO ONLY — supplier list price from source inventory, not a verified MSRP', 'demo']));
    if (appr.status !== 'approved') { console.log(`  skip ${c.reference}: ${appr.status}`); continue; }
    const tier = EVIDENCE_TIER_LABEL[c.evidence_tier] ?? EVIDENCE_TIER_LABEL.D;
    const [{ id }] = await d.as('gw_inventory', (q) => q.query<{ id: string }>(
      'select api_inventory.publish($1,$2,$3,$4,$5,$6,$7) as id',
      [hash, c.item_id, factualTitle(c.collection_en, c.reference, 'en'), factualTitle(c.collection_en, c.reference, 'ar'),
        factualDescription(c.collection_en, c.reference, c.specs, 'en'), factualDescription(c.collection_en, c.reference, c.specs, 'ar'),
        `${tier.ar}. لم يُعتمد المرجع الكامل لهذه القطعة من العلامة التجارية بعد.`]));
    published.push(id);
  }
  console.log(`demo-published ${published.length} watches`);

  // Drops: one LIVE now (local-only direct insert), then scheduled future drops via the real API.
  const nowDubai = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Dubai' }));
  const liveDate = new Date(nowDubai);
  if (nowDubai.getHours() < 20) liveDate.setDate(liveDate.getDate() - 1); // yesterday 20:00 -> today 20:00 is live
  const iso = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  if (published.length) {
    const [live] = await d.owner((q) => q.query<{ drop_id: string }>(
      `insert into operations.daily_drops (drop_date, public_watch_id, item_id, offer_id, opens_at, closes_at, hold_minutes)
       select $1::date, w.public_watch_id, w.item_id, o.offer_id, ($1::date + time '20:00') at time zone 'Asia/Dubai',
              (($1::date + time '20:00') at time zone 'Asia/Dubai') + interval '24 hours', 30
       from public_catalog.watches_public w join public_catalog.offers_public o using (public_watch_id)
       where w.public_watch_id = $2
       on conflict (drop_date) do nothing returning drop_id`, [iso(liveDate), published[0]]));
    if (live) {
      for (const cid of customerIds) {
        await d.owner((q) => q.query(
          `insert into operations.drop_entries (drop_id, customer_id, registered_at)
           select $1, $2, opens_at - interval '2 hours' from operations.daily_drops where drop_id = $1 on conflict do nothing`, [live.drop_id, cid]));
      }
      console.log(`live demo drop: ${iso(liveDate)} (synthetic members pre-registered)`);
    }
    for (let i = 1; i < Math.min(published.length, 6); i++) {
      const dt = new Date(liveDate); dt.setDate(dt.getDate() + i);
      await d.as('gw_inventory', (q) => q.query('select api_inventory.schedule_drop($1,$2,$3,$4)', [hash, published[i], iso(dt), 30]))
        .catch((e) => console.log(`  schedule ${iso(dt)} skipped: ${(e as Error).message}`));
    }
  }
  await d.owner((q) => q.query('update security.admin_sessions set revoked = true where session_hash = $1', [hash]));
}

main().catch((e) => { console.error(e); process.exit(1); });
