import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { getWatchesByIds, listWatches, recordEvent, todayDrop, upcomingDrops, type PublicWatch } from '@/lib/server/catalog';
import { DropFacts, media, shortTitle, WatchCard } from '@/components/site';
import { Rail } from '@/components/client';

export const dynamic = 'force-dynamic';

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  const [drop, watches, upcoming] = await Promise.all([todayDrop(), listWatches(), upcomingDrops()]);
  const byId = new Map(watches.map((w) => [w.public_watch_id, w]));
  const missing = [drop?.public_watch_id, upcoming[0]?.public_watch_id].filter((id): id is string => Boolean(id) && !byId.has(id!));
  for (const w of missing.length ? await getWatchesByIds(missing) : []) byId.set(w.public_watch_id, w);
  const dropWatch = drop ? byId.get(drop.public_watch_id) ?? null : null;
  const nextWatch = (upcoming[0] && byId.get(upcoming[0].public_watch_id)) || watches.find((w) => w.public_watch_id !== dropWatch?.public_watch_id) || null;
  const rest = watches.filter((w) => w.public_watch_id !== dropWatch?.public_watch_id);
  await recordEvent('page_view', `/${locale}`);

  // collections in catalogue order of size; tabs for the four largest, one representative image each
  const groups = new Map<string, PublicWatch[]>();
  for (const w of rest) {
    const k = w.collection ?? 'Franck Muller';
    groups.set(k, [...(groups.get(k) ?? []), w]);
  }
  const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const tabs = [
    { label: d.watches.filters.all, items: rest.slice(0, 12) },
    ...ranked.slice(0, 3).map(([label, items]) => ({ label, items })),
  ].filter((g) => g.items.length > 0);
  const featureCollection = rest.find((w) => w.public_watch_id !== nextWatch?.public_watch_id) ?? nextWatch;
  const dateFmt = (iso: string) => new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short' });

  return (
    <>
      {/* Three-panel hero: next piece · framed Drop card · tonight's piece */}
      <section className="hero3">
        {nextWatch && (
          <Link href={`/${locale}/watches/${nextWatch.slug}`} className="panel-img secondary">
            <img src={media(nextWatch.image_key, 'tile')} alt={shortTitle(nextWatch, locale)} width={1200} height={1500} fetchPriority="low" />
            <span className="cap kicker">{upcoming[0] ? `${d.ui.next} · ${dateFmt(upcoming[0].opens_at)}` : d.ui.fromVault}</span>
          </Link>
        )}
        <div className="card-wrap">
          <div className="frame">
            <span className="kicker">{d.home.heroKicker}</span>
            <h1 className="display" style={{ fontSize: 'clamp(32px, 3vw, 46px)' }}>{d.home.heroTitle}</h1>
            {drop && dropWatch ? (
              <>
                <p className="lede">{d.ui.tonight}: <span style={{ color: 'var(--text)' }}>{shortTitle(dropWatch, locale)}</span></p>
                <DropFacts drop={drop} locale={locale} />
              </>
            ) : (
              <p className="lede">{d.home.noDropBody}</p>
            )}
            <div className="hero-actions" style={{ justifyContent: 'center' }}>
              <Link href={`/${locale}/daily-drop`} className="btn solid">{d.home.join}</Link>
            </div>
          </div>
        </div>
        {dropWatch ? (
          <Link href={`/${locale}/watches/${dropWatch.slug}`} className="panel-img">
            <img src={media(dropWatch.image_key, 'tile')} alt={shortTitle(dropWatch, locale)} width={1200} height={1500} fetchPriority="high" />
            <span className="cap kicker">{d.ui.tonight}</span>
          </Link>
        ) : nextWatch && (
          <Link href={`/${locale}/watches/${nextWatch.slug}`} className="panel-img">
            <img src={media(nextWatch.image_key, 'tile')} alt={shortTitle(nextWatch, locale)} width={1200} height={1500} />
          </Link>
        )}
      </section>

      {tabs.length > 0 && (
        <section className="section">
          <div className="wrap">
            <div className="section-head center">
              <span className="kicker">{d.ui.fromVault}</span>
              <h2 className="display" style={{ marginTop: 12 }}>{d.home.curated}</h2>
            </div>
            <Rail
              prevLabel={d.ui.previous}
              nextLabel={d.ui.nextBtn}
              groups={tabs.map((g) => ({ label: g.label, content: g.items.map((w) => <WatchCard key={w.public_watch_id} w={w} locale={locale} />) }))}
            />
            <div className="center" style={{ marginTop: 40 }}>
              <Link href={`/${locale}/watches`} className="link-line">{d.ui.viewAll}</Link>
            </div>
          </div>
        </section>
      )}

      <section className="section tight">
        <div className="wrap duo">
          <Link href={`/${locale}/daily-drop`} className="feature">
            {dropWatch && <img src={media(dropWatch.image_key, 'tile')} alt="" loading="lazy" width={1200} height={1500} />}
            <div className="copy">
              <span className="kicker">{d.home.heroKicker}</span>
              <h3>{d.drop.title}</h3>
              <span className="small" style={{ color: 'var(--text-2)' }}>{d.ui.dropFeatureBody}</span>
              <span className="link-line">{d.ui.discover}</span>
            </div>
          </Link>
          <Link href={`/${locale}/watches`} className="feature">
            {featureCollection && <img src={media(featureCollection.image_key, 'tile')} alt="" loading="lazy" width={1200} height={1500} />}
            <div className="copy">
              <span className="kicker">{d.brand}</span>
              <h3>{d.watches.title}</h3>
              <span className="small" style={{ color: 'var(--text-2)' }}>{d.ui.collectionFeatureBody}</span>
              <span className="link-line">{d.ui.discover}</span>
            </div>
          </Link>
        </div>
      </section>

      {ranked.length > 1 && (
        <section className="section band">
          <div className="wrap">
            <Rail
              heading={<h2 className="display" style={{ fontSize: 'clamp(24px, 2.4vw, 32px)' }}>{d.ui.byCollection}</h2>}
              prevLabel={d.ui.previous}
              nextLabel={d.ui.nextBtn}
              groups={[{
                label: d.ui.byCollection,
                content: ranked.map(([name, items]) => (
                  <Link key={name} href={`/${locale}/watches?collection=${encodeURIComponent(name)}`} className="coll-card">
                    <div className="tile"><img src={media(items[0].image_key, 'tile')} alt="" loading="lazy" width={1200} height={1500} /></div>
                    <span>{name} <span className="muted" style={{ letterSpacing: 0 }}>({items.length})</span></span>
                  </Link>
                )),
              }]}
            />
          </div>
        </section>
      )}

      <section className="section">
        <div className="wrap">
          <div className="section-head center">
            <span className="kicker">{d.ui.principlesKicker}</span>
            <h2 className="display" style={{ marginTop: 12 }}>{d.home.trustTitle}</h2>
            <p className="lede" style={{ marginTop: 14 }}>{d.home.heroBody}</p>
          </div>
          <div className="principles">
            {d.home.trust.map(([h, p], i) => (
              <div key={h}><span className="n">{String(i + 1).padStart(2, '0')}</span><h3>{h}</h3><p>{p}</p></div>
            ))}
          </div>
          <p className="small muted center" style={{ marginTop: 40 }}>{d.independent}</p>
        </div>
      </section>
    </>
  );
}
