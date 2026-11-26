/**
 * Synthetic fixtures (spec §8.8: tests use synthetic data only). Builds an
 * in-memory database with the real migrations and drives it through the real
 * API functions wherever possible.
 */
import { createPgliteDb, type Db } from '../lib/server/db';
import { encrypt, newToken, otpHash, phoneLookup } from '../lib/server/crypto';

export const SYN_SERIAL = 'SYN-SERIAL-7781';

export interface Fixture {
  db: Db;
  admin: Record<'owner' | 'sales' | 'sales2' | 'inventory' | 'finance', Buffer>;
  customers: Array<{ id: string; web: Buffer; phone: string }>;
  itemId: string;
  publicWatchId: string;
  dropId: string;
}

export async function adminSession(db: Db, email: string, roles: string[]): Promise<Buffer> {
  const { hash } = newToken();
  await db.owner((q) => q.query(
    `with u as (insert into security.admin_users (email, display_name, roles, password_hash, mfa_enrolled)
                values ($1, $1, $2, 'x', true)
                on conflict (email) do update set roles = excluded.roles returning admin_id)
     insert into security.admin_sessions (session_hash, admin_id, aal, expires_at) select $3, admin_id, 'mfa', now() + interval '1 hour' from u`,
    [email, roles, hash]));
  return hash;
}

export async function registerCustomer(db: Db, phone: string, name = 'Synthetic Person'): Promise<{ id: string; web: Buffer; phone: string }> {
  const [{ id }] = await db.as('gw_customer', (q) => q.query<{ id: string }>(
    'select api_customer.start_registration($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
    [phoneLookup(phone), encrypt(phone), phone.slice(-4), encrypt(name), 'en', 'AE', false, 'test', otpHash('otp', '123456')]));
  const web = newToken().hash;
  const [{ cid }] = await db.as('gw_customer', (q) => q.query<{ cid: string }>(
    'select api_customer.verify_otp($1,$2,$3) as cid', [id, otpHash('otp', '123456'), web]));
  return { id: cid, web, phone };
}

/** Conversation session as the messaging service would create it for a verified sender. */
export async function whatsappSession(db: Db, phone: string): Promise<Buffer> {
  const { hash } = newToken();
  await db.as('gw_messaging', (q) => q.query('select * from api_messaging.open_conversation($1, $2)', [phoneLookup(phone), hash]));
  return hash;
}

export async function importItem(db: Db, n: number, priceHkd = 100000) {
  const [{ id }] = await db.as('gw_import', (q) => q.query<{ id: string }>(
    'select api_import.upsert_item($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) as id',
    [n, `9999 SC SYN${n}`, `${SYN_SERIAL}-${n}`, priceHkd, 1, 'abc', '{}', '{}', 0.25, 'Long Island', 'probable',
      JSON.stringify({ material: ['white_gold_18k'], movement: ['automatic'] }), 'B', 'synthetic evidence', ['https://example.com/ref'], [], `derivatives/${String(n).padStart(3, '0')}`]));
  return id;
}

export async function publish(db: Db, adminInv: Buffer, adminFin: Buffer, itemId: string, refPriceHkd = 100000) {
  await db.as('gw_inventory', (q) => q.query('select api_inventory.update_checks($1,$2,true,true,true,$3,null)', [adminInv, itemId, 'approved']));
  const [appr] = await db.as('gw_pricing', (q) => q.query<{ status: string }>(
    'select * from api_pricing.approve_reference_price($1,$2,$3,$4,$5,$6,$7)',
    [adminFin, itemId, refPriceHkd, 'HKD', 'https://example.com/price', 'Synthetic evidence label', null]));
  if (appr.status !== 'approved') throw new Error(appr.status);
  const [{ id }] = await db.as('gw_inventory', (q) => q.query<{ id: string }>(
    'select api_inventory.publish($1,$2,$3,$4,$5,$6,$7) as id', [adminInv, itemId, 'T', 'ع', 'Description', 'وصف', 'ملخص']));
  return id;
}

/** A live drop (opened 1h ago). Direct insert is test-only: the API refuses past dates by design. */
export async function liveDrop(db: Db, publicWatchId: string, registered: string[]) {
  const [{ drop_id }] = await db.owner((q) => q.query<{ drop_id: string }>(
    `with d as (select (current_date - case when now() < ((current_date + time '20:00') at time zone 'Asia/Dubai') then 1 else 0 end) as dd)
     insert into operations.daily_drops (drop_date, public_watch_id, item_id, offer_id, opens_at, closes_at, hold_minutes)
     select d.dd, w.public_watch_id, w.item_id, o.offer_id, (d.dd + time '20:00') at time zone 'Asia/Dubai',
            ((d.dd + time '20:00') at time zone 'Asia/Dubai') + interval '24 hours', 30
     from d, public_catalog.watches_public w join public_catalog.offers_public o using (public_watch_id)
     where w.public_watch_id = $1 returning drop_id`, [publicWatchId]));
  for (const c of registered) {
    await db.owner((q) => q.query(
      `insert into operations.drop_entries (drop_id, customer_id, registered_at)
       select $1, $2, opens_at - interval '1 hour' from operations.daily_drops where drop_id = $1`, [drop_id, c]));
  }
  return drop_id;
}

export async function buildFixture(): Promise<Fixture> {
  const db = await createPgliteDb();
  const admin = {
    owner: await adminSession(db, 'owner@test.local', ['owner']),
    sales: await adminSession(db, 'sales@test.local', ['sales_rep']),
    sales2: await adminSession(db, 'sales2@test.local', ['sales_rep']),
    inventory: await adminSession(db, 'inv@test.local', ['inventory_manager']),
    finance: await adminSession(db, 'fin@test.local', ['finance_manager']),
  };
  const customers = [
    await registerCustomer(db, '+971500000101', 'Alpha Synthetic'),
    await registerCustomer(db, '+971500000102', 'Beta Synthetic'),
    await registerCustomer(db, '+971500000103', 'Gamma Synthetic'),
  ];
  const itemId = await importItem(db, 1);
  const publicWatchId = await publish(db, admin.inventory, admin.finance, itemId);
  const dropId = await liveDrop(db, publicWatchId, customers.map((c) => c.id));
  return { db, admin, customers, itemId, publicWatchId, dropId };
}

export async function expectPgError(p: Promise<unknown>, code?: string) {
  try {
    await p;
  } catch (e) {
    if (code && (e as { code?: string }).code !== code) {
      throw new Error(`expected ${code}, got ${(e as { code?: string }).code}: ${(e as Error).message}`);
    }
    return (e as { code?: string }).code;
  }
  throw new Error('expected a database error, but the call succeeded');
}
