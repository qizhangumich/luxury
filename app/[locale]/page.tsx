import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { getWatchesByIds, listWatches, recordEvent, todayDrop } from '@/lib/server/catalog';
import { DropHero, WatchCard } from '@/components/site';

export const dynamic = 'force-dynamic';

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  const [drop, watches] = await Promise.all([todayDrop(), listWatches()]);
  const dropWatch = drop ? (await getWatchesByIds([drop.public_watch_id]))[0] : null;
  const curated = watches.filter((w) => w.public_watch_id !== drop?.public_watch_id && w.is_available).slice(0, 6);
  await recordEvent('page_view', `/${locale}`);

  return (
    <>
      <section className="vault hero">
        <div className="wrap hero-grid">
          <div>
            <span className="kicker">{d.home.heroKicker}</span>
            <h1 className="display" style={{ margin: '18px 0 22px' }}>{d.home.heroTitle}</h1>
            <p className="lede">{d.home.heroBody}</p>
            <div className="hero-actions">
              <Link href={`/${locale}/daily-drop`} className="btn light">{d.home.join}</Link>
              <Link href={`/${locale}/watches`} className="btn ghost" style={{ color: '#efe9df', borderColor: '#5a5247' }}>{d.home.browse}</Link>
            </div>
            <p className="small muted" style={{ marginTop: 28 }}>{d.independent}</p>
          </div>
          {drop && dropWatch ? (
            <DropHero drop={drop} watch={dropWatch} locale={locale} />
          ) : (
            <div className="drop-card">
              <h2 className="display" style={{ fontSize: 30 }}>{d.home.noDropTitle}</h2>
              <p className="muted">{d.home.noDropBody}</p>
            </div>
          )}
        </div>
      </section>

      {curated.length > 0 && (
        <section className="section">
          <div className="wrap">
            <div className="section-head">
              <div>
                <span className="kicker">{d.brand}</span>
                <h2 className="display">{d.home.curated}</h2>
              </div>
              <Link href={`/${locale}/watches`} className="btn ghost sm">{d.home.browse}</Link>
            </div>
            <div className="grid">
              {curated.map((w) => <WatchCard key={w.public_watch_id} w={w} locale={locale} />)}
            </div>
          </div>
        </section>
      )}

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="wrap">
          <div className="section-head"><h2 className="display">{d.home.trustTitle}</h2></div>
          <div className="trust">
            {d.home.trust.map(([h, p]) => (
              <div key={h}><h3>{h}</h3><p>{p}</p></div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
