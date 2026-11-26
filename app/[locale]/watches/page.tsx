import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { collections, listWatches, recordEvent } from '@/lib/server/catalog';
import { specLabel } from '@/lib/specs';
import { WatchCard } from '@/components/site';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const d = dictionaries[locale];
  return { title: d.watches.title, description: d.watches.intro,
    alternates: { canonical: `/${locale}/watches`, languages: { en: '/en/watches', ar: '/ar/watches' } } };
}

const MATERIALS = ['rose_gold_18k', 'white_gold_18k', 'yellow_gold_18k', 'stainless_steel', 'titanium', 'platinum'];
const MOVEMENTS = ['automatic', 'quartz', 'manual_winding'];

export default async function Watches({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ collection?: string; material?: string; movement?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const sp = await searchParams;
  const f = {
    collection: typeof sp.collection === 'string' ? sp.collection.slice(0, 60) : undefined,
    material: MATERIALS.includes(sp.material ?? '') ? sp.material : undefined,
    movement: MOVEMENTS.includes(sp.movement ?? '') ? sp.movement : undefined,
  };
  const d = dictionaries[locale];
  const [watches, colls] = await Promise.all([listWatches(f), collections()]);
  await recordEvent('page_view', `/${locale}/watches`);

  const q = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { ...f, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return `/${locale}/watches${s ? `?${s}` : ''}`;
  };

  return (
    <section className="section">
      <div className="wrap">
        <div className="section-head">
          <div>
            <span className="kicker">{d.brand}</span>
            <h1 className="display">{d.watches.title}</h1>
            <p className="lede">{d.watches.intro}</p>
          </div>
        </div>
        <nav className="filters" aria-label={d.watches.filters.collection}>
          <Link href={q({ collection: undefined })} aria-current={!f.collection ? 'true' : undefined}>{d.watches.filters.all}</Link>
          {colls.map((c) => (
            <Link key={c.collection} href={q({ collection: c.collection })} aria-current={f.collection === c.collection ? 'true' : undefined}>
              {c.collection} <span className="muted">({c.n})</span>
            </Link>
          ))}
        </nav>
        <nav className="filters" aria-label={d.watches.filters.material}>
          {MATERIALS.map((m) => (
            <Link key={m} href={q({ material: f.material === m ? undefined : m })} aria-current={f.material === m ? 'true' : undefined}>
              {specLabel('material', m, locale)}
            </Link>
          ))}
          {MOVEMENTS.map((m) => (
            <Link key={m} href={q({ movement: f.movement === m ? undefined : m })} aria-current={f.movement === m ? 'true' : undefined}>
              {specLabel('movement', m, locale)}
            </Link>
          ))}
        </nav>
        {watches.length === 0 ? (
          <p className="panel">{d.watches.empty}</p>
        ) : (
          <div className="grid">{watches.map((w) => <WatchCard key={w.public_watch_id} w={w} locale={locale} />)}</div>
        )}
      </div>
    </section>
  );
}
