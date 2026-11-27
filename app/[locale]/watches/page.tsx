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

  const chosen: Array<[string, string]> = [
    ...(f.collection ? [[f.collection, q({ collection: undefined })] as [string, string]] : []),
    ...(f.material ? [[specLabel('material', f.material, locale), q({ material: undefined })] as [string, string]] : []),
    ...(f.movement ? [[specLabel('movement', f.movement, locale), q({ movement: undefined })] as [string, string]] : []),
  ];

  return (
    <>
      <header className="page-title wrap">
        <span className="kicker">{d.brand}</span>
        <h1 className="display" style={{ marginTop: 14 }}>{d.watches.title}</h1>
        <p className="lede">{d.watches.intro}</p>
      </header>
      <section className="wrap" style={{ paddingBottom: 'clamp(56px, 7vw, 100px)' }}>
        <div className="filterbar">
          <div className="group">
            <details className="dd">
              <summary>{d.watches.filters.collection}</summary>
              <div className="menu">
                <Link href={q({ collection: undefined })} aria-current={!f.collection ? 'true' : undefined}>{d.watches.filters.all}</Link>
                {colls.map((c) => (
                  <Link key={c.collection} href={q({ collection: c.collection })} aria-current={f.collection === c.collection ? 'true' : undefined}>
                    <span>{c.collection}</span><span className="muted">{c.n}</span>
                  </Link>
                ))}
              </div>
            </details>
            <details className="dd">
              <summary>{d.watches.filters.material}</summary>
              <div className="menu">
                {MATERIALS.map((m) => (
                  <Link key={m} href={q({ material: f.material === m ? undefined : m })} aria-current={f.material === m ? 'true' : undefined}>{specLabel('material', m, locale)}</Link>
                ))}
              </div>
            </details>
            <details className="dd">
              <summary>{d.watches.filters.movement}</summary>
              <div className="menu">
                {MOVEMENTS.map((m) => (
                  <Link key={m} href={q({ movement: f.movement === m ? undefined : m })} aria-current={f.movement === m ? 'true' : undefined}>{specLabel('movement', m, locale)}</Link>
                ))}
              </div>
            </details>
          </div>
          <span className="small muted num">{watches.length} {d.ui.pieces}</span>
        </div>
        {chosen.length > 0 && (
          <div className="active-filters">
            {chosen.map(([label, href]) => <Link key={label} href={href} className="tag gold">{label} ×</Link>)}
            <Link href={`/${locale}/watches`} className="tag">{d.ui.allFilters}</Link>
          </div>
        )}
        {watches.length === 0 ? (
          <p className="panel">{d.watches.empty}</p>
        ) : (
          <div className="grid">{watches.map((w) => <WatchCard key={w.public_watch_id} w={w} locale={locale} />)}</div>
        )}
      </section>
    </>
  );
}
