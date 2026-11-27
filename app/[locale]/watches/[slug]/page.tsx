import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale } from '@/lib/i18n';
import { getWatchBySlug, recordEvent, todayDrop, upcomingDrops } from '@/lib/server/catalog';
import { currentCustomer } from '@/lib/server/customer';
import { env } from '@/lib/server/env';
import { SPEC_GROUPS, SPEC_GROUP_LABELS, specLabel } from '@/lib/specs';
import { EvidenceBlock, media, shortTitle } from '@/components/site';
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
    openGraph: { images: [{ url: media(w.image_key, 'square'), width: 1200, height: 1200 }] },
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

  const shipping = locale === 'ar'
    ? 'تُشحن الساعات مؤمَّنة من هونغ كونغ، والمدة التقديرية نحو 7 أيام إلى دول الخليج حسب الجمارك والخدمات اللوجستية. نوضح الرسوم والضريبة قبل الدفع. إذا لم تطابق الساعة وصفها المؤكَّد، تواصل معنا خلال 7 أيام من التسليم.'
    : 'Ships insured from Hong Kong; around 7 days to the GCC depending on customs and logistics. Duties and VAT are disclosed before payment. If a delivered watch does not match its confirmed description, contact us within 7 days of delivery.';

  return (
    <div className="wrap">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <nav className="crumbs">
        <Link href={`/${locale}`}>{d.nav.home}</Link> <span aria-hidden="true">/</span> <Link href={`/${locale}/watches`}>{d.watches.title}</Link> <span aria-hidden="true">/</span> <span dir="ltr">{w.reference}</span>
      </nav>
      <div className="pdp">
        <div className="gallery">
          <div className="tile">
            {liveDrop && <span className="badge solid">{d.drop.title}</span>}
            <img src={media(w.image_key, 'tile')} alt={locale === 'ar' ? w.title_ar : w.title_en} width={1200} height={1500} />
          </div>
          <p className="small muted" style={{ marginTop: 12 }}>{d.ui.photoNote}</p>
        </div>
        <div style={{ display: 'grid', gap: 26, alignContent: 'start' }}>
          <div>
            <span className="kicker">{w.collection ?? 'Franck Muller'}</span>
            <h1>{shortTitle(w, locale)}</h1>
            <p className="muted num" dir="ltr" style={{ textAlign: locale === 'ar' ? 'right' : 'left', margin: 0, letterSpacing: '.06em' }}>{d.watches.reference} {w.reference}</p>
          </div>

          <div className="buybox">
            {liveDrop && offer ? (
              <>
                <span className={`state-pill ${liveDrop.state}`}>{d.drop.state[liveDrop.state]}</span>
                <div style={{ display: 'flex', gap: 24, alignItems: 'end', flexWrap: 'wrap' }}>
                  <Price aed={Number(offer.price)} locale={locale} className="price-big" />
                  <span className="muted"><Price aed={Number(offer.reference_price_aed)} locale={locale} strike /> <span className="small">{d.drop.reference}</span></span>
                </div>
                <p className="small muted" style={{ margin: 0 }}>{d.drop.evidence}: <a href={offer.reference_evidence_url} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>{offer.reference_evidence_label}</a></p>
                <Link href={`/${locale}/daily-drop`} className="btn solid block">{d.drop.claim}</Link>
              </>
            ) : (
              <>
                <span className="kicker" style={{ color: w.is_available ? 'var(--gold)' : 'var(--muted)' }}>{w.is_available ? d.watches.available : d.watches.sold}</span>
                <span style={{ fontFamily: 'var(--font-display)', fontSize: 26, lineHeight: 1.2 }}>{w.is_available ? d.watches.priceOnRequest : d.watches.sold}</span>
                {scheduled && w.is_available && (
                  <p className="small muted" style={{ margin: 0 }}>
                    {d.watches.inDrop} {new Date(scheduled).toLocaleString(locale === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} (GST)
                  </p>
                )}
                {w.is_available && <a href="#inquire" className="btn block">{d.watches.inquire}</a>}
              </>
            )}
          </div>

          <div>
            <details className="acc" open>
              <summary>{d.ui.description}</summary>
              <div className="acc-body"><p style={{ margin: 0 }}>{locale === 'ar' ? w.description_ar : w.description_en}</p></div>
            </details>
            <details className="acc" open>
              <summary>{d.watches.specs}</summary>
              <div className="acc-body">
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
            </details>
            <details className="acc">
              <summary>{d.watches.verification}</summary>
              <div className="acc-body"><EvidenceBlock w={w} locale={locale} bare /></div>
            </details>
            <details className="acc">
              <summary>{d.ui.shipping}</summary>
              <div className="acc-body"><p style={{ margin: 0 }}>{shipping}</p></div>
            </details>
          </div>

          {w.is_available && (
            <div className="panel" id="inquire">
              {me ? <InquiryForm locale={locale} publicWatchId={w.public_watch_id} /> : (
                <p style={{ margin: 0 }}>{d.drop.signInFirst} <Link href={`/${locale}/daily-drop#join`} style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>{d.nav.drop}</Link></p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
