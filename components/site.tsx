import Link from 'next/link';
import { dictionaries, type Locale } from '@/lib/i18n';
import { EVIDENCE_TIER_LABEL, specLabel } from '@/lib/specs';
import type { DropInfo, PublicWatch } from '@/lib/server/catalog';
import { Countdown, CurrencySelect, LangSwitch, MenuToggle, NavLinks, Price } from './client';

export const media = (key: string, variant: 'tile' | 'thumb' | 'square' = 'tile') => `/api/media/${key}/${variant}`;

export const shortTitle = (w: PublicWatch, locale: Locale) => (locale === 'ar' ? w.title_ar : w.title_en).split('—')[0].trim();

export function Header({ locale, signedIn }: { locale: Locale; signedIn: boolean }) {
  const d = dictionaries[locale];
  const links: Array<[string, string]> = [
    ['/daily-drop', d.nav.drop], ['/watches', d.nav.watches], ['/how-it-works', d.nav.how],
    ['/my-reservations', d.nav.mine + (signedIn ? ' •' : '')],
  ];
  return (
    <header className="header">
      <div className="wrap">
        <MenuToggle label={locale === 'ar' ? 'القائمة' : 'Menu'} />
        <Link href={`/${locale}`} className="logo" aria-label={d.brand}>
          <b>GULF WATCH VAULT</b>
          <span>{locale === 'ar' ? 'نادي الساعات الخاص' : 'Private Watch Club'}</span>
        </Link>
        <nav id="site-nav" className="nav" aria-label="Primary">
          <NavLinks locale={locale} links={links} />
        </nav>
        <div className="header-tools">
          <CurrencySelect label={locale === 'ar' ? 'العملة' : 'Currency'} />
          <LangSwitch locale={locale} label={d.langSwitch} />
        </div>
      </div>
    </header>
  );
}

export function Footer({ locale }: { locale: Locale }) {
  const d = dictionaries[locale];
  return (
    <>
      <section className="signup">
        <div className="wrap">
          <span className="kicker">{d.ui.signupKicker}</span>
          <h2 className="display" style={{ marginTop: 16 }}>{d.ui.signupTitle}</h2>
          <p className="lede">{d.ui.signupBody}</p>
          <Link href={`/${locale}/daily-drop#join`} className="btn">{d.ui.signupCta}</Link>
        </div>
      </section>
      <footer className="footer">
        <div className="wrap">
          <div className="cols">
            <div>
              <div className="logo" style={{ alignItems: 'flex-start' }}><b>GULF WATCH VAULT</b><span>{locale === 'ar' ? 'نادي الساعات الخاص' : 'Private Watch Club'}</span></div>
              <p style={{ marginTop: 20, maxWidth: '34ch' }}>{d.footer.shipping}</p>
            </div>
            <div>
              <h4>{d.ui.footExplore}</h4>
              <nav>
                <Link href={`/${locale}/daily-drop`}>{d.nav.drop}</Link>
                <Link href={`/${locale}/watches`}>{d.nav.watches}</Link>
              </nav>
            </div>
            <div>
              <h4>{d.ui.footCare}</h4>
              <nav>
                <Link href={`/${locale}/how-it-works`}>{d.nav.how}</Link>
                <Link href={`/${locale}/my-reservations`}>{d.nav.mine}</Link>
              </nav>
            </div>
            <div>
              <h4>{d.ui.footLegal}</h4>
              <nav>
                <Link href={`/${locale}/privacy`}>{d.footer.rights}</Link>
              </nav>
            </div>
          </div>
          <div className="legal">
            <span>{d.independent} Franck Muller® is a trademark of its owner.</span>
            <span>© {new Date().getFullYear()} Gulf Watch Vault</span>
          </div>
        </div>
      </footer>
    </>
  );
}

export function WatchCard({ w, locale, badge }: { w: PublicWatch; locale: Locale; badge?: string }) {
  const d = dictionaries[locale].watches;
  const mats = (w.specs.material ?? []).map((m) => specLabel('material', m, locale)).join(' · ');
  return (
    <Link href={`/${locale}/watches/${w.slug}`} className="card">
      <div className="tile">
        {badge ? <span className="badge">{badge}</span> : !w.is_available && <span className="badge">{d.sold}</span>}
        <img src={media(w.image_key, 'tile')} alt={locale === 'ar' ? w.title_ar : w.title_en} loading="lazy" width={1200} height={1500} />
      </div>
      <div className="body">
        <span className="title"><span className="coll">{w.collection ?? 'Franck Muller'}</span>{shortTitle(w, locale)}</span>
        <span className="ref num" dir="ltr" style={{ textAlign: locale === 'ar' ? 'right' : 'left' }}>{d.reference} {w.reference}</span>
        {mats && <span className="meta">{mats}</span>}
      </div>
    </Link>
  );
}

const UNITS: Record<Locale, [string, string, string]> = { en: ['hours', 'min', 'sec'], ar: ['ساعة', 'دقيقة', 'ثانية'] };

/** Drop status, real countdown and evidenced prices: shared by the home hero and the Drop page. */
export function DropFacts({ drop, locale, align = 'center' }: { drop: DropInfo; locale: Locale; align?: 'center' | 'start' }) {
  const d = dictionaries[locale];
  const live = drop.state === 'open' || drop.state === 'on_hold';
  const target = drop.state === 'scheduled' ? drop.opens_at : drop.closes_at;
  const pct = Math.round((Number(drop.offer_price) / Number(drop.reference_price_aed)) * 100);
  return (
    <div style={{ display: 'grid', gap: 18, justifyItems: align }}>
      <span className={`state-pill ${drop.state}`}>{d.drop.state[drop.state]}</span>
      {(live || drop.state === 'scheduled') && (
        <div style={{ display: 'grid', gap: 10, justifyItems: align }}>
          <span className="small muted">{drop.state === 'scheduled' ? d.drop.opensIn : d.drop.closesIn}</span>
          <Countdown target={target} labels={UNITS[locale]} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 28, alignItems: 'end', flexWrap: 'wrap', justifyContent: align === 'center' ? 'center' : 'flex-start' }}>
        <div style={{ display: 'grid', gap: 8, justifyItems: align }}>
          <span className="kicker" style={{ color: 'var(--muted)' }}>{d.drop.dropPrice}</span>
          <Price aed={Number(drop.offer_price)} locale={locale} className="price-big" />
        </div>
        <div style={{ display: 'grid', gap: 8, justifyItems: align }}>
          <span className="kicker" style={{ color: 'var(--muted)' }}>{d.drop.reference}</span>
          <Price aed={Number(drop.reference_price_aed)} locale={locale} strike />
          <span className="small muted">{pct}% {d.drop.saving}</span>
        </div>
      </div>
      <p className="small muted" style={{ margin: 0, textAlign: align === 'center' ? 'center' : 'start' }}>
        {d.drop.evidence}: <a href={drop.reference_evidence_url} rel="noopener noreferrer nofollow" target="_blank" style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>{drop.reference_evidence_label}</a>
      </p>
    </div>
  );
}

export function DropHero({ drop, watch, locale }: { drop: DropInfo; watch: PublicWatch; locale: Locale }) {
  return (
    <div className="drop-card">
      <Link href={`/${locale}/watches/${watch.slug}`} className="tile" style={{ display: 'block' }}>
        <img src={media(watch.image_key, 'tile')} alt={locale === 'ar' ? watch.title_ar : watch.title_en} width={1200} height={1500} />
      </Link>
      <div className="inner"><DropFacts drop={drop} locale={locale} align="start" /></div>
    </div>
  );
}

export function EvidenceBlock({ w, locale, bare }: { w: PublicWatch; locale: Locale; bare?: boolean }) {
  const d = dictionaries[locale].watches;
  const tier = EVIDENCE_TIER_LABEL[w.evidence_tier] ?? EVIDENCE_TIER_LABEL.D;
  return (
    <div className={bare ? undefined : 'panel'} style={{ display: 'grid', gap: 8 }}>
      {!bare && <span className="kicker">{d.verification}</span>}
      <strong style={{ color: 'var(--text)' }}>{tier[locale]}</strong>
      <span className="small muted">{locale === 'ar' ? w.evidence_summary_ar : w.evidence_summary_en}</span>
      {w.collection_confidence !== 'confirmed' && <span className="small muted">{d.collectionTentative}</span>}
      <span className="small muted">{d.codeBasis}</span>
    </div>
  );
}
