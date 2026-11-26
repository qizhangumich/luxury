import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { getWatchesByIds, recordEvent, todayDrop, upcomingDrops } from '@/lib/server/catalog';
import { currentCustomer, myReservations } from '@/lib/server/customer';
import { DropHero, EvidenceBlock, WatchCard } from '@/components/site';
import { DropButtons, JoinForm } from '@/components/forms';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return { title: dictionaries[locale].drop.title, alternates: { canonical: `/${locale}/daily-drop`, languages: { en: '/en/daily-drop', ar: '/ar/daily-drop' } } };
}

export default async function DailyDrop({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  const [drop, upcoming, me] = await Promise.all([todayDrop(), upcomingDrops(), currentCustomer()]);
  const ids = [drop?.public_watch_id, ...upcoming.map((u) => u.public_watch_id)].filter(Boolean) as string[];
  const watches = await getWatchesByIds(ids);
  const byId = new Map(watches.map((w) => [w.public_watch_id, w]));
  const dropWatch = drop ? byId.get(drop.public_watch_id) : undefined;
  const mine = me ? await myReservations().catch(() => null) : null;
  const myEntry = drop && mine ? mine.entries.find((e) => e.drop_id === drop.drop_id) : undefined;
  await recordEvent('page_view', `/${locale}/daily-drop`);

  const live = drop && (drop.state === 'open' || drop.state === 'on_hold');
  let action: 'register' | 'claim' | 'registered' | null = null;
  if (drop && me) {
    if (drop.state === 'scheduled') action = myEntry ? 'registered' : 'register';
    else if (live && myEntry?.status === 'registered') action = 'claim';
  }
  const fmt = (iso: string) => new Date(iso).toLocaleString(locale === 'ar' ? 'ar-AE' : 'en-AE',
    { timeZone: 'Asia/Dubai', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <section className="vault hero" style={{ paddingBottom: 56 }}>
        <div className="wrap hero-grid" style={{ alignItems: 'start' }}>
          <div>
            <span className="kicker">{d.home.heroKicker}</span>
            <h1 className="display" style={{ margin: '16px 0 18px' }}>{d.drop.title}</h1>
            {dropWatch ? (
              <>
                <h2 className="display" style={{ fontSize: 28, color: '#efe9df' }}>{locale === 'ar' ? dropWatch.title_ar : dropWatch.title_en}</h2>
                <p className="muted">{drop && fmt(drop.opens_at)} (GST)</p>
                <div style={{ marginTop: 26 }}>
                  {!me && drop && drop.state !== 'sold' && drop.state !== 'closed' && <p className="lede">{d.drop.signInFirst}</p>}
                  {action && drop && <DropButtons locale={locale} dropId={drop.drop_id} mode={action} />}
                  {live && me && !myEntry && <p className="small muted" style={{ marginTop: 10 }}>{d.drop.notEligible}</p>}
                  {myEntry && myEntry.status !== 'registered' && (
                    <p className="state-pill" style={{ marginTop: 14 }}>
                      {d.mine.status[myEntry.status] ?? myEntry.status}{myEntry.queue_position ? ` · #${myEntry.queue_position}` : ''}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <>
                <h2 className="display" style={{ fontSize: 30 }}>{d.home.noDropTitle}</h2>
                <p className="lede">{d.home.noDropBody}</p>
              </>
            )}
            <div className="panel" style={{ marginTop: 32, background: 'transparent', borderColor: '#3a342b', color: '#d9d0c2' }}>
              <span className="kicker">{d.drop.rules}</span>
              <ol className="steps" style={{ marginTop: 14 }}>
                {d.drop.rulesList.map((r) => <li key={r}><span>{r}</span></li>)}
              </ol>
              <p className="small" style={{ marginBottom: 0 }}><Link href={`/${locale}/how-it-works`} style={{ textDecoration: 'underline' }}>{d.nav.how}</Link></p>
            </div>
          </div>
          <div style={{ display: 'grid', gap: 20 }}>
            {drop && dropWatch && <DropHero drop={drop} watch={dropWatch} locale={locale} />}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 32, alignItems: 'start' }}>
          {!me ? <JoinForm locale={locale} /> : (
            <div className="panel">
              <span className="kicker">{d.nav.mine}</span>
              <p>{locale === 'ar' ? `تم التحقق من رقم واتساب المنتهي بـ ${me.phone_last4}.` : `WhatsApp number ending ${me.phone_last4} is verified.`}</p>
              <Link href={`/${locale}/my-reservations`} className="btn ghost sm">{d.nav.mine}</Link>
            </div>
          )}
          {dropWatch && <EvidenceBlock w={dropWatch} locale={locale} />}
        </div>
      </section>

      {upcoming.length > 0 && (
        <section className="section" style={{ paddingTop: 0 }}>
          <div className="wrap">
            <div className="section-head"><h2 className="display">{d.drop.upcoming}</h2></div>
            <div className="grid">
              {upcoming.map((u) => {
                const w = byId.get(u.public_watch_id);
                return w ? <WatchCard key={u.drop_date} w={w} locale={locale} badge={new Date(u.opens_at).toLocaleDateString(locale === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short' })} /> : null;
              })}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
