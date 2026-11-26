import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { currentCustomer, myReservations } from '@/lib/server/customer';
import { getWatchesByIds } from '@/lib/server/catalog';
import { DeclineButton, JoinForm, MarketingToggle, SignOutButton } from '@/components/forms';
import { Price } from '@/components/client';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function MyReservations({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  const me = await currentCustomer();
  if (!me) {
    return (
      <section className="section"><div className="wrap" style={{ maxWidth: 560 }}>
        <h1 className="display">{d.mine.title}</h1>
        <p className="lede">{d.mine.signedOut}</p>
        <JoinForm locale={locale} />
      </div></section>
    );
  }
  const { reservations, entries } = await myReservations();
  const watches = await getWatchesByIds([...new Set([...reservations, ...entries].map((r) => r.public_watch_id))]);
  const byId = new Map(watches.map((w) => [w.public_watch_id, w]));
  const title = (id: string) => {
    const w = byId.get(id);
    return w ? <Link href={`/${locale}/watches/${w.slug}`} style={{ textDecoration: 'underline' }}>{locale === 'ar' ? w.title_ar : w.title_en}</Link> : '—';
  };
  const dt = (iso: string | null) => iso ? new Date(iso).toLocaleString(locale === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', dateStyle: 'medium', timeStyle: 'short' }) : '—';

  return (
    <section className="section">
      <div className="wrap" style={{ display: 'grid', gap: 32 }}>
        <div className="section-head" style={{ marginBottom: 0 }}>
          <div>
            <h1 className="display">{d.mine.title}</h1>
            <p className="muted">{locale === 'ar' ? `واتساب •••• ${me.phone_last4}` : `WhatsApp •••• ${me.phone_last4}`}</p>
          </div>
          <SignOutButton locale={locale} />
        </div>

        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{d.watches.title}</th><th>Status</th><th>{d.mine.holdUntil}</th><th>{d.mine.quote}</th><th></th></tr></thead>
            <tbody>
              {reservations.length === 0 && <tr><td colSpan={5} className="muted">{d.mine.none}</td></tr>}
              {reservations.map((r) => (
                <tr key={r.reservation_id}>
                  <td>{title(r.public_watch_id)}</td>
                  <td>{d.mine.status[r.order_status ?? r.status] ?? r.status}{r.delivery_estimate && r.order_status ? <div className="small muted">{r.delivery_estimate}</div> : null}</td>
                  <td className="num">{dt(r.hold_expires_at)}</td>
                  <td>{r.quoted_price_aed ? <Price aed={Number(r.quoted_price_aed)} locale={locale} /> : '—'}</td>
                  <td>{(r.status === 'held' || r.status === 'quoted') && <DeclineButton locale={locale} reservationId={r.reservation_id} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div>
          <h2 className="kicker" style={{ marginBottom: 12 }}>{d.mine.entries}</h2>
          <div className="table-wrap">
            <table className="table">
              <tbody>
                {entries.length === 0 && <tr><td className="muted">{d.mine.none}</td></tr>}
                {entries.map((e) => (
                  <tr key={e.drop_id}>
                    <td className="num">{e.drop_date}</td>
                    <td>{title(e.public_watch_id)}</td>
                    <td>{d.mine.status[e.status] ?? e.status}{e.queue_position ? ` · #${e.queue_position}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <strong>{d.mine.marketing}</strong>
            <div className="muted small">{me.marketing_opt_in ? d.mine.marketingOn : d.mine.marketingOff}</div>
          </div>
          <MarketingToggle locale={locale} on={me.marketing_opt_in} />
        </div>
      </div>
    </section>
  );
}
