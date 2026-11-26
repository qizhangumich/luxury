import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { getWatchBySlug, recordEvent, todayDrop, upcomingDrops } from '@/lib/server/catalog';
import { currentCustomer } from '@/lib/server/customer';
import { env } from '@/lib/server/env';
import { SPEC_GROUPS, SPEC_GROUP_LABELS, specLabel } from '@/lib/specs';
import { EvidenceBlock, media } from '@/components/site';
import { Price } from '@/components/client';
import { InquiryForm } from '@/components/forms';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string; slug: string }> }): Promise<Metadata> {
  const { locale, slug } = await params;
  if (!isLocale(locale)) return {};
  const r = await getWatchBySlug(slug);
  if (!r) return {};
  const w = r.watch;
  return {
    title: locale === 'ar' ? w.title_ar : w.title_en,
    description: (locale === 'ar' ? w.description_ar : w.description_en).slice(0, 155),
    alternates: { canonical: `/${locale}/watches/${slug}`, languages: { en: `/en/watches/${slug}`, ar: `/ar/watches/${slug}` } },
    openGraph: { images: [{ url: media(w.image_key, 'square'), width: 900, height: 900 }] },
  };
}

export default async function WatchPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  if (!isLocale(locale)) notFound();
  const r = await getWatchBySlug(slug);
  if (!r) notFound();
  const { watch: w, offer } = r;
  const d = dictionaries[locale];
  const [drop, upcoming, me] = await Promise.all([todayDrop(), upcomingDrops(), currentCustomer()]);
  const liveDrop = drop && drop.public_watch_id === w.public_watch_id && (drop.state === 'open' || drop.state === 'on_hold') ? drop : null;
  const scheduled = (drop?.public_watch_id === w.public_watch_id && drop.state === 'scheduled' ? drop.opens_at : null)
    ?? upcoming.find((u) => u.public_watch_id === w.public_watch_id)?.opens_at ?? null;
  await recordEvent('page_view', `/${locale}/watches`);

  // Structured data mirrors only what is visible and true: an Offer only while the Drop price is genuinely live.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: w.title_en,
    brand: { '@type': 'Brand', name: 'Franck Muller' },
    mpn: w.reference,
    image: [`${env.siteUrl}${media(w.image_key, 'square')}`],
    description: w.description_en,
    ...(liveDrop && offer ? {
      offers: {
        '@type': 'Offer', price: Number(offer.price).toFixed(0), priceCurrency: 'AED',
        availability: drop?.state === 'open' ? 'https://schema.org/InStock' : 'https://schema.org/LimitedAvailability',
        url: `${env.siteUrl}/${locale}/watches/${w.slug}`,
        seller: { '@type': 'Organization', name: 'Gulf Watch Vault' },
      },
    } : {}),
  };

  return (
    <div className="wrap">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <nav className="small muted" style={{ paddingTop: 24 }}>
        <Link href={`/${locale}/watches`}>{d.watches.title}</Link> / <span dir="ltr">{w.reference}</span>
      </nav>
      <div className="pdp">
        <div>
          <div className="img"><img src={media(w.image_key, 'tile')} alt={locale === 'ar' ? w.title_ar : w.title_en} width={1200} height={1500} /></div>
          <p className="small muted" style={{ marginTop: 10 }}>
            {locale === 'ar' ? 'صورة حقيقية للقطعة من مصدر المخزون. تعديلات العرض تقتصر على القص والإضاءة والخلفية دون تغيير الساعة.' : 'Real photograph from the source inventory. Presentation edits are limited to crop, tone and background; the watch itself is unaltered.'}
          </p>
        </div>
        <div style={{ display: 'grid', gap: 24, alignContent: 'start' }}>
          <div>
            <span className="kicker">{w.collection ?? 'Franck Muller'}</span>
            <h1 className="display" style={{ fontSize: 'clamp(30px,3.6vw,46px)', margin: '10px 0' }}>{locale === 'ar' ? w.title_ar : w.title_en}</h1>
            <p className="muted num" dir="ltr" style={{ textAlign: locale === 'ar' ? 'right' : 'left', margin: 0 }}>{d.watches.reference} {w.reference}</p>
          </div>

          <div className="panel">
            {liveDrop && offer ? (
              <>
                <span className="kicker">{d.drop.title}</span>
                <div style={{ display: 'flex', gap: 24, alignItems: 'end', flexWrap: 'wrap', marginTop: 8 }}>
                  <Price aed={Number(offer.price)} locale={locale} className="price-big" />
                  <span className="muted"><Price aed={Number(offer.reference_price_aed)} locale={locale} strike /> {d.drop.reference}</span>
                </div>
                <p className="small muted">{d.drop.evidence}: <a href={offer.reference_evidence_url} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline' }}>{offer.reference_evidence_label}</a></p>
                <Link href={`/${locale}/daily-drop`} className="btn gold">{d.drop.claim}</Link>
              </>
            ) : (
              <>
                <strong>{w.is_available ? d.watches.priceOnRequest : d.watches.sold}</strong>
                {scheduled && w.is_available && (
                  <p className="small muted" style={{ marginBottom: 0 }}>
                    {d.watches.inDrop} {new Date(scheduled).toLocaleString(locale === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} (GST)
                  </p>
                )}
              </>
            )}
          </div>

          <p style={{ margin: 0 }}>{locale === 'ar' ? w.description_ar : w.description_en}</p>

          <div>
            <h2 className="kicker" style={{ marginBottom: 12 }}>{d.watches.specs}</h2>
            <dl className="specs">
              <dt>{d.watches.reference}</dt><dd className="num" dir="ltr" style={{ textAlign: locale === 'ar' ? 'right' : 'left' }}>{w.reference}</dd>
              {SPEC_GROUPS.map((g) => {
                const vals = w.specs[g] ?? [];
                return vals.length ? [
                  <dt key={`${g}t`}>{SPEC_GROUP_LABELS[g][locale]}</dt>,
                  <dd key={`${g}d`}>{vals.map((v) => specLabel(g, v, locale)).join(locale === 'ar' ? '، ' : ', ')}</dd>,
                ] : null;
              })}
            </dl>
          </div>

          <EvidenceBlock w={w} locale={locale} />

          {w.is_available && (
            <div className="panel">
              {me ? <InquiryForm locale={locale} publicWatchId={w.public_watch_id} /> : (
                <p style={{ margin: 0 }}>{d.drop.signInFirst} <Link href={`/${locale}/daily-drop`} style={{ textDecoration: 'underline' }}>{d.nav.drop}</Link></p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
