import 'server-only';
import { db } from './db';
import type { Specs } from '../specs';

/** Public catalog reads — gw_web role, approved columns only (spec §4.3). */
export interface PublicWatch {
  public_watch_id: string;
  slug: string;
  brand: string;
  collection: string | null;
  collection_confidence: string;
  reference: string;
  title_en: string;
  title_ar: string;
  description_en: string;
  description_ar: string;
  specs: Specs;
  evidence_tier: string;
  evidence_summary_en: string;
  evidence_summary_ar: string;
  image_key: string;
  is_available: boolean;
  published_at: string;
  updated_at: string;
}

export interface PublicOffer {
  offer_id: string;
  public_watch_id: string;
  price: string;
  currency: 'AED';
  reference_price: string;
  reference_currency: string;
  reference_price_aed: string;
  reference_evidence_url: string;
  reference_evidence_label: string;
  terms_en: string;
  terms_ar: string;
  status: string;
}

export interface DropInfo {
  drop_id: string;
  drop_date: string;
  public_watch_id: string;
  opens_at: string;
  closes_at: string;
  state: 'scheduled' | 'open' | 'on_hold' | 'sold' | 'closed' | 'cancelled';
  hold_minutes: number;
  offer_price: string;
  currency: string;
  reference_price_aed: string;
  reference_evidence_label: string;
  reference_evidence_url: string;
}

const COLS = `public_watch_id, slug, brand, collection, collection_confidence, reference, title_en, title_ar,
  description_en, description_ar, specs, evidence_tier, evidence_summary_en, evidence_summary_ar, image_key,
  is_available, published_at, updated_at`;

export async function listWatches(f: { collection?: string; material?: string; movement?: string } = {}) {
  return (await db()).as('gw_web', (q) =>
    q.query<PublicWatch>(
      `select ${COLS} from public_catalog.watches_public
       where ($1::text is null or collection = $1)
         and ($2::text is null or specs->'material' ? $2)
         and ($3::text is null or specs->'movement' ? $3)
       order by is_available desc, published_at desc limit 200`,
      [f.collection ?? null, f.material ?? null, f.movement ?? null],
    ),
  );
}

export async function getWatchBySlug(slug: string) {
  if (!/^[a-z0-9-]{3,160}$/.test(slug)) return null;
  return (await db()).as('gw_web', async (q) => {
    const [w] = await q.query<PublicWatch>(`select ${COLS} from public_catalog.watches_public where slug = $1`, [slug]);
    if (!w) return null;
    const offers = await q.query<PublicOffer>(
      `select * from public_catalog.offers_public where public_watch_id = $1 order by approved_at desc limit 1`,
      [w.public_watch_id],
    );
    return { watch: w, offer: offers[0] ?? null };
  });
}

export async function getWatchesByIds(ids: string[]) {
  if (!ids.length) return [];
  return (await db()).as('gw_web', (q) =>
    q.query<PublicWatch>(`select ${COLS} from public_catalog.watches_public where public_watch_id = any($1::text[])`, [ids]),
  );
}

export async function collections() {
  return (await db()).as('gw_web', (q) =>
    q.query<{ collection: string; n: number }>(
      `select collection, count(*)::int as n from public_catalog.watches_public where collection is not null
       group by collection order by n desc`,
    ),
  );
}

export async function todayDrop(): Promise<DropInfo | null> {
  const rows = await (await db()).as('gw_web', (q) => q.query<DropInfo>('select * from api_public.today_drop()'));
  return rows[0] ?? null;
}

export async function upcomingDrops() {
  return (await db()).as('gw_web', (q) =>
    q.query<{ drop_date: string; public_watch_id: string; opens_at: string }>('select * from api_public.upcoming_drops(7)'),
  );
}

export async function recordEvent(event: string, path: string) {
  try {
    await (await db()).as('gw_web', (q) => q.query('select api_public.record_event($1, $2)', [event, path]));
  } catch {
    /* analytics must never break a page */
  }
}

export async function resolveMedia(imageKey: string): Promise<string | null> {
  if (!/^[a-f0-9]{32}$/.test(imageKey)) return null;
  const rows = await (await db()).as('gw_web', (q) =>
    q.query<{ dir: string | null }>('select api_public.resolve_media($1) as dir', [imageKey]),
  );
  return rows[0]?.dir ?? null;
}
