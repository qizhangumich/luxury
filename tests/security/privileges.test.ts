/**
 * Spec §12 acceptance tests — database trust boundaries, tested against the
 * EFFECTIVE privileges of every service role (spec §8.2), not just happy paths.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildFixture, expectPgError, importItem, SYN_SERIAL, type Fixture } from '../helpers';
import type { ServiceRole } from '../../lib/server/db';

let f: Fixture;
beforeAll(async () => { f = await buildFixture(); });

const ROLES: ServiceRole[] = ['gw_web', 'gw_customer', 'gw_ai', 'gw_messaging', 'gw_admin_auth', 'gw_crm', 'gw_inventory',
  'gw_pricing', 'gw_privacy', 'gw_seo', 'gw_import', 'gw_auditor'];
const VAULTS = ['pdz_customer', 'pdz_commercial', 'operations', 'catalog_staging', 'security', 'seo'];

describe('effective privileges (default deny)', () => {
  it('no service role can read or write any table outside public_catalog (auditor: audit log only)', async () => {
    const rows = await f.db.owner((q) => q.query<{ role: string; tbl: string; priv: string }>(
      `select r.rolname as role, n.nspname || '.' || c.relname as tbl, p.priv
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       cross join (values ${ROLES.map((r) => `('${r}')`).join(',')}) as r(rolname)
       cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) as p(priv)
       where c.relkind = 'r' and n.nspname = any($1) and has_table_privilege(r.rolname, c.oid, p.priv)`, [VAULTS]));
    const allowed = rows.filter((r) => !(r.role === 'gw_auditor' && r.priv === 'SELECT' && /security\.(access_audit|security_events)/.test(r.tbl)));
    expect(allowed).toEqual([]);
  });

  it('no service role has USAGE on the Protected Data Zone schemas', async () => {
    const rows = await f.db.owner((q) => q.query<{ role: string; schema: string }>(
      `select r as role, s as schema from unnest($1::text[]) r, unnest(array['pdz_customer','pdz_commercial','operations','catalog_staging']) s
       where has_schema_privilege(r, s, 'USAGE')`, [ROLES]));
    expect(rows).toEqual([]);
  });

  it('AI role can execute only the enumerated ai_gateway + api_public functions', async () => {
    const rows = await f.db.owner((q) => q.query<{ fn: string }>(
      `select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where has_function_privilege('gw_ai', p.oid, 'EXECUTE')
         and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_%'`));
    const fns = rows.map((r) => r.fn).filter((x) => !x.startsWith('public.')).sort();
    for (const fn of fns) expect(fn).toMatch(/^(ai_gateway|api_public)\./);
    expect(fns).toEqual(expect.arrayContaining([
      'ai_gateway.list_public_watches', 'ai_gateway.get_public_watch_details', 'ai_gateway.get_approved_offer',
      'ai_gateway.join_daily_drop', 'ai_gateway.get_my_reservation_status', 'ai_gateway.create_customer_inquiry',
      'ai_gateway.request_human_handoff', 'ai_gateway.send_customer_message',
    ]));
  });

  it('WhatsApp AI cannot read raw vault tables or call back-office APIs', async () => {
    await expectPgError(f.db.as('gw_ai', (q) => q.query('select * from pdz_customer.customer_identity')), '42501');
    await expectPgError(f.db.as('gw_ai', (q) => q.query('select * from pdz_commercial.purchase_costs')), '42501');
    await expectPgError(f.db.as('gw_ai', (q) => q.query('select * from api_crm.my_cases($1)', [f.admin.owner])), '42501');
    await expectPgError(f.db.as('gw_ai', (q) => q.query('select security.audit($1,$2,$3,$4,$5,$6,$7)', ['ai', 'x', 'x', null, null, null, 'allowed'])), '42501');
  });

  it('SEO role sees published catalog + aggregates only', async () => {
    await expectPgError(f.db.as('gw_seo', (q) => q.query('select * from pdz_customer.contact_methods')), '42501');
    await expectPgError(f.db.as('gw_seo', (q) => q.query('select * from operations.reservations')), '42501');
    const cat = await f.db.as('gw_seo', (q) => q.query('select * from api_seo.published_catalog()'));
    expect(JSON.stringify(cat)).not.toContain(SYN_SERIAL);
  });
});

describe('public surfaces leak no commercial or customer fields', () => {
  it('public columns contain no cost, margin, supplier, serial, inventory number or internal item id', async () => {
    const cols = await f.db.owner((q) => q.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
       where grantee = 'gw_web' and table_schema = 'public_catalog' and privilege_type = 'SELECT'`));
    const names = cols.map((c) => c.column_name);
    expect(names.length).toBeGreaterThan(5);
    for (const n of names) expect(n).not.toMatch(/cost|margin|supplier|serial|inventory_no|item_id|floor/);
    await expectPgError(f.db.as('gw_web', (q) => q.query('select item_id from public_catalog.watches_public')), '42501');
  });

  it('a full public read contains no serial or supplier price', async () => {
    const all = await f.db.as('gw_web', (q) => q.query(
      `select w.public_watch_id, w.slug, w.reference, w.title_en, w.title_ar, w.description_en, w.description_ar, w.specs,
              w.evidence_summary_en, w.image_key, o.*
       from public_catalog.watches_public w left join public_catalog.offers_public o using (public_watch_id)`));
    const s = JSON.stringify(all);
    expect(s).not.toContain(SYN_SERIAL);
    expect(s).not.toMatch(/"cost|25000/);
  });

  it('today_drop exposes only approved offer fields', async () => {
    const [d] = await f.db.as('gw_web', (q) => q.query<Record<string, unknown>>('select * from api_public.today_drop()'));
    expect(Object.keys(d).sort()).toEqual(['closes_at', 'currency', 'drop_date', 'drop_id', 'hold_minutes', 'offer_price', 'opens_at',
      'public_watch_id', 'reference_evidence_label', 'reference_evidence_url', 'reference_price_aed', 'state'].sort());
  });
});

describe('ownership: customers only see their own records', () => {
  it('cannot read another customer reservation by changing an id', async () => {
    const [a, b] = f.customers;
    const [held] = await f.db.as('gw_customer', (q) => q.query<{ result: string; reservation_id: string }>('select * from api_customer.claim_drop($1,$2)', [a.web, f.dropId]));
    expect(held.result).toBe('held');
    const bView = await f.db.as('gw_customer', (q) => q.query<{ reservation_id: string }>('select * from api_customer.my_reservations($1)', [b.web]));
    expect(bView.map((r) => r.reservation_id)).not.toContain(held.reservation_id);
    await expectPgError(f.db.as('gw_customer', (q) => q.query('select api_customer.decline_hold($1,$2)', [b.web, held.reservation_id])), 'P0002');
  });

  it('unauthenticated session is rejected', async () => {
    await expectPgError(f.db.as('gw_customer', (q) => q.query('select * from api_customer.my_reservations($1)', [Buffer.alloc(32)])), '28000');
  });
});

describe('inventory safety: one physical watch cannot be held or sold twice', () => {
  it('simultaneous claims produce exactly one hold; others are wait-listed', async () => {
    const g = await buildFixture(); // independent database: nobody has claimed yet
    const { itemId, dropId } = g;
    const results = await Promise.all(g.customers.map((c) =>
      g.db.as('gw_customer', (q) => q.query<{ result: string }>('select * from api_customer.claim_drop($1,$2)', [c.web, dropId])).then((r) => r[0].result)));
    expect(results.filter((r) => r === 'held')).toHaveLength(1);
    expect(results.filter((r) => r === 'waitlisted')).toHaveLength(2);

    // the database constraint itself refuses a second live lock, even bypassing the API
    await expectPgError(g.db.owner((q) => q.query(
      `insert into operations.inventory_locks (item_id, drop_id, customer_id, status, expires_at) values ($1, $2, gen_random_uuid(), 'held', now() + interval '1 hour')`,
      [itemId, dropId])), '23505');

    // expiry promotes the first wait-listed member, still exactly one hold
    await g.db.owner((q) => q.query("update operations.inventory_locks set expires_at = now() - interval '1 second' where drop_id = $1 and status = 'held'", [dropId]));
    const again = await g.db.as('gw_customer', (q) => q.query<{ result: string }>('select * from api_customer.claim_drop($1,$2)', [g.customers[0].web, dropId]));
    expect(['not_eligible', 'waitlisted', 'already_held']).toContain(again[0].result);
    const holds = await g.db.owner((q) => q.query<{ n: number }>("select count(*)::int n from operations.inventory_locks where drop_id = $1 and status = 'held'", [dropId]));
    expect(holds[0].n).toBe(1);
    const promoted = await g.db.owner((q) => q.query<{ n: number }>("select count(*)::int n from operations.outbound_messages where template_id = 'drop_hold_offered'"));
    expect(promoted[0].n).toBeGreaterThanOrEqual(1);
  });

  it('members who registered after opening cannot claim (advance sign-up rule)', async () => {
    const { registerCustomer } = await import('../helpers');
    const late = await registerCustomer(f.db, '+971500000199');
    const [drop] = await f.db.as('gw_web', (q) => q.query<{ drop_id: string }>('select drop_id from api_public.today_drop()'));
    const r = await f.db.as('gw_customer', (q) => q.query<{ result: string }>('select * from api_customer.claim_drop($1,$2)', [late.web, drop.drop_id]));
    expect(r[0].result).toBe('not_eligible');
  });
});

describe('back office: roles, re-authentication, audit', () => {
  it('a sales rep cannot approve prices or view costs', async () => {
    await expectPgError(f.db.as('gw_pricing', (q) => q.query('select * from api_pricing.cost_view($1,$2)', [f.admin.sales, f.itemId])), '42501');
    await expectPgError(f.db.as('gw_pricing', (q) => q.query('select * from api_pricing.approve_reference_price($1,$2,$3,$4,$5,$6,$7)',
      [f.admin.sales, f.itemId, 1, 'AED', 'https://x.test', 'label', null])), '42501');
  });

  it('contact reveal requires assignment + fresh re-auth and is audited', async () => {
    const [c] = await f.db.as('gw_crm', (q) => q.query<{ case_id: string }>('select case_id from api_crm.my_cases($1) limit 1', [f.admin.sales]));
    expect(c).toBeTruthy();
    const masked = await f.db.as('gw_crm', (q) => q.query<{ phone_masked: string }>('select phone_masked from api_crm.my_cases($1)', [f.admin.sales]));
    for (const m of masked) expect(m.phone_masked).toMatch(/^••••( \d{4})?$/);
    // not assigned -> nothing returned, denial audited (committed)
    expect(await f.db.as('gw_crm', (q) => q.query('select * from api_crm.reveal_contact($1,$2,$3)', [f.admin.sales, c.case_id, 'call customer']))).toEqual([]);
    await f.db.as('gw_crm', (q) => q.query('select api_crm.claim_case($1,$2)', [f.admin.sales, c.case_id]));
    // another rep cannot reveal someone else's case
    expect(await f.db.as('gw_crm', (q) => q.query('select * from api_crm.reveal_contact($1,$2,$3)', [f.admin.sales2, c.case_id, 'call customer']))).toEqual([]);
    // stale re-auth -> denied
    await f.db.owner((q) => q.query("update security.admin_sessions set reauth_at = now() - interval '1 hour' where session_hash = $1", [f.admin.sales]));
    await expectPgError(f.db.as('gw_crm', (q) => q.query('select * from api_crm.reveal_contact($1,$2,$3)', [f.admin.sales, c.case_id, 'call customer'])), '28P01');
    await f.db.as('gw_admin_auth', (q) => q.query('select api_admin.reauthenticate($1)', [f.admin.sales]));
    const [r] = await f.db.as('gw_crm', (q) => q.query<{ phone_ct: Uint8Array }>('select * from api_crm.reveal_contact($1,$2,$3)', [f.admin.sales, c.case_id, 'call customer']));
    expect(r.phone_ct).toBeTruthy();
    const audit = await f.db.owner((q) => q.query<{ outcome: string }>("select outcome from security.access_audit where action = 'reveal_contact'"));
    expect(audit.map((a) => a.outcome)).toEqual(expect.arrayContaining(['allowed', 'denied']));
  });

  it('sales cannot quote below the approved offer', async () => {
    const res = await f.db.owner((q) => q.query<{ reservation_id: string; case_id: string }>(
      `select r.reservation_id, c.case_id from operations.reservations r join operations.crm_cases c using (reservation_id)
       where r.status = 'held' limit 1`));
    if (!res[0]) return;
    await f.db.owner((q) => q.query('update operations.crm_cases set assigned_admin_id = (select admin_id from security.admin_sessions where session_hash = $1) where case_id = $2', [f.admin.sales, res[0].case_id]));
    await expectPgError(f.db.as('gw_crm', (q) => q.query('select api_crm.issue_quote($1,$2,$3,$4)', [f.admin.sales, res[0].reservation_id, 1000, 24])), '42501');
  });

  it('publication gate refuses unchecked items; floor check rejects loss-making offers', async () => {
    const item = await importItem(f.db, 3, 100000);
    await expectPgError(f.db.as('gw_inventory', (q) => q.query('select api_inventory.publish($1,$2,$3,$4,$5,$6,$7)', [f.admin.inventory, item, 'a', 'b', 'c', 'd', 'e'])), '22023');
    const [r] = await f.db.as('gw_pricing', (q) => q.query<{ status: string; offer_price_aed: string | null }>(
      'select * from api_pricing.approve_reference_price($1,$2,$3,$4,$5,$6,$7)', [f.admin.finance, item, 50000, 'HKD', 'https://example.com/p', 'Evidence label', null]));
    expect(r.status).toBe('rejected_below_floor');
    expect(r.offer_price_aed).toBeNull();
  });

  it('audit log is append-only and its hash chain verifies', async () => {
    await expectPgError(f.db.owner((q) => q.query("update security.access_audit set outcome = 'allowed'")));
    const [v] = await f.db.as('gw_auditor', (q) => q.query<{ ok: boolean }>('select * from security.verify_audit_chain()'));
    expect(v.ok).toBe(true);
  });
});

describe('marketing consent', () => {
  it('opt-out suppresses queued promotional messages and blocks future ones', async () => {
    const c = f.customers[2];
    await f.db.owner((q) => q.query(`insert into pdz_customer.consents (customer_id, purpose, granted, notice_version, source) values ($1,'marketing_whatsapp',true,'t','test')`, [c.id]));
    await f.db.owner((q) => q.query(`insert into operations.outbound_messages (customer_id, template_id, enqueued_by) values ($1,'drop_reminder','system')`, [c.id]));
    await f.db.as('gw_customer', (q) => q.query('select api_customer.set_marketing_consent($1,false,$2)', [c.web, 'test']));
    await f.db.owner((q) => q.query(`insert into operations.outbound_messages (customer_id, template_id, enqueued_by) values ($1,'drop_reminder','system')`, [c.id]));
    const sent = await f.db.as('gw_messaging', (q) => q.query<{ customer_id: string; template_id: string }>('select customer_id, template_id from api_messaging.claim_outbound(100)'));
    expect(sent.filter((m) => m.customer_id === c.id && m.template_id === 'drop_reminder')).toEqual([]);
    const sup = await f.db.owner((q) => q.query<{ n: number }>("select count(*)::int n from operations.outbound_messages where customer_id = $1 and status = 'suppressed'", [c.id]));
    expect(sup[0].n).toBe(2);
  });
});

describe('sale confirmation', () => {
  it('payment confirmation marks the watch sold and prevents any further hold', async () => {
    const [res] = await f.db.owner((q) => q.query<{ reservation_id: string; item_id: string; case_id: string }>(
      `select r.reservation_id, r.item_id, c.case_id from operations.reservations r join operations.crm_cases c using (reservation_id) where r.status = 'held' limit 1`));
    const lead = (await import('../helpers')).adminSession;
    const leadSess = await lead(f.db, 'lead@test.local', ['sales_lead']);
    await f.db.owner((q) => q.query('update operations.crm_cases set assigned_admin_id = (select admin_id from security.admin_sessions where session_hash = $1) where case_id = $2', [leadSess, res.case_id]));
    const [offer] = await f.db.owner((q) => q.query<{ price: string }>(
      'select o.price from operations.reservations r join operations.daily_drops d using (drop_id) join public_catalog.offers_public o using (offer_id) where r.reservation_id = $1', [res.reservation_id]));
    await f.db.as('gw_crm', (q) => q.query('select api_crm.issue_quote($1,$2,$3,$4)', [leadSess, res.reservation_id, Number(offer.price), 24]));
    await f.db.as('gw_crm', (q) => q.query('select api_crm.confirm_payment($1,$2,$3)', [leadSess, res.reservation_id, Buffer.from('enc')]));
    const [st] = await f.db.owner((q) => q.query<{ status: string }>('select status from operations.inventory_items where item_id = $1', [res.item_id]));
    expect(st.status).toBe('sold');
    await expectPgError(f.db.owner((q) => q.query(
      `insert into operations.inventory_locks (item_id, customer_id, status, expires_at) values ($1, gen_random_uuid(), 'held', now() + interval '1 hour')`, [res.item_id])), '23505');
  });
});
