import Link from 'next/link';
import { dictionaries, type Locale } from '@/lib/i18n';
import { EVIDENCE_TIER_LABEL, specLabel } from '@/lib/specs';
import type { DropInfo, PublicWatch } from '@/lib/server/catalog';
import { Countdown, CurrencySelect, LangSwitch, MenuToggle, NavLinks, Price } from './client';

export const media = (key: string, variant: 'tile' | 'thumb' | 'square' = 'tile') => `/api/media/${key}/${variant}`;

export function Header({ locale, signedIn }: { locale: Locale; signedIn: boolean }) {
  const d = dictionaries[locale];
  const links: Array<[string, string]> = [
    ['/daily-drop', d.nav.drop], ['/watches', d.nav.watches], ['/how-it-works', d.nav.how],
    ['/my-reservations', d.nav.mine + (signedIn ? ' •' : '')],
  ];
  return (
    <header className="header">
      <div className="wrap">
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
          <MenuToggle label={locale === 'ar' ? 'القائمة' : 'Menu'} />
        </div>
      </div>
    </header>
  );
}

export function Footer({ locale }: { locale: Locale }) {
  const d = dictionaries[locale];
  return (
    <footer className="footer">
      <div className="wrap">
        <div>
          <div className="logo" style={{ color: '#efe9df' }}><b>GULF WATCH VAULT</b><span>{d.tagline}</span></div>
          <p style={{ marginTop: 16 }}>{d.footer.shipping}</p>
        </div>
        <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          <Link href={`/${locale}/daily-drop`}>{d.nav.drop}</Link>
          <Link href={`/${locale}/watches`}>{d.nav.watches}</Link>
          <Link href={`/${locale}/how-it-works`}>{d.nav.how}</Link>
        </div>
        <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          <Link href={`/${locale}/privacy`}>{d.footer.rights}</Link>
          <Link href={`/${locale}/my-reservations`}>{d.nav.mine}</Link>
        </div>
        <p className="legal">{d.independent} Franck Muller® is a trademark of its owner. © {new Date().getFullYear()} Gulf Watch Vault.</p>
      </div>
    </footer>
  );
}

export function WatchCard({ w, locale, badge }: { w: PublicWatch; locale: Locale; badge?: string }) {
  const d = dictionaries[locale].watches;
  const mats = (w.specs.material ?? []).map((m) => specLabel('material', m, locale)).join(' · ');
  return (
    <Link href={`/${locale}/watches/${w.slug}`} className="card">
      <div className="img"><img src={media(w.image_key, 'tile')} alt={locale === 'ar' ? w.title_ar : w.title_en} loading="lazy" width={1200} height={1500} /></div>
      <div className="body">
        <span className="kicker">{w.collection ?? 'Franck Muller'}</span>
        <span className="title">{locale === 'ar' ? w.title_ar.split('—')[0] : w.title_en.split('—')[0]}</span>
        <span className="ref num" dir="ltr" style={{ textAlign: locale === 'ar' ? 'right' : 'left' }}>{d.reference} {w.reference}</span>
        {mats && <span className="small muted">{mats}</span>}
        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <span className={`tag ${w.is_available ? 'gold' : 'muted'}`}>{w.is_available ? d.available : d.sold}</span>
          {badge && <span className="tag">{badge}</span>}
        </span>
      </div>
    </Link>
  );
}

export function DropHero({ drop, watch, locale }: { drop: DropInfo; watch: PublicWatch; locale: Locale }) {
  const d = dictionaries[locale];
  const live = drop.state === 'open' || drop.state === 'on_hold';
  const target = drop.state === 'scheduled' ? drop.opens_at : drop.closes_at;
  const pct = Math.round((Number(drop.offer_price) / Number(drop.reference_price_aed)) * 100);
  const units: [string, string, string] = locale === 'ar' ? ['ساعة', 'دقيقة', 'ثانية'] : ['hours', 'min', 'sec'];
  return (
    <div className="drop-card">
      <Link href={`/${locale}/watches/${watch.slug}`} className="img" style={{ display: 'block' }}>
        <img src={media(watch.image_key, 'tile')} alt={locale === 'ar' ? watch.title_ar : watch.title_en} width={1200} height={1500} />
      </Link>
      <div className="drop-meta">
        <span className={`state-pill ${drop.state}`}>{d.drop.state[drop.state]}</span>
        {(live || drop.state === 'scheduled') && (
          <div>
            <div className="muted small" style={{ marginBottom: 6 }}>{drop.state === 'scheduled' ? d.drop.opensIn : d.drop.closesIn}</div>
            <Countdown target={target} labels={units} />
          </div>
        )}
      </div>
      <hr className="rule" style={{ background: '#3a342b', margin: '18px 0' }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <div className="muted small">{d.drop.dropPrice}</div>
          <Price aed={Number(drop.offer_price)} locale={locale} className="price-big" />
        </div>
        <div style={{ textAlign: 'end' }}>
          <div className="muted small">{d.drop.reference}</div>
          <Price aed={Number(drop.reference_price_aed)} locale={locale} strike />
          <div className="small muted">{pct}% {d.drop.saving}</div>
        </div>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>
        {d.drop.evidence}: <a href={drop.reference_evidence_url} rel="noopener noreferrer nofollow" target="_blank" style={{ textDecoration: 'underline' }}>{drop.reference_evidence_label}</a>
      </p>
    </div>
  );
}

export function EvidenceBlock({ w, locale }: { w: PublicWatch; locale: Locale }) {
  const d = dictionaries[locale].watches;
  const tier = EVIDENCE_TIER_LABEL[w.evidence_tier] ?? EVIDENCE_TIER_LABEL.D;
  return (
    <div className="panel" style={{ display: 'grid', gap: 8 }}>
      <span className="kicker">{d.verification}</span>
      <strong>{tier[locale]}</strong>
      <span className="small muted">{locale === 'ar' ? w.evidence_summary_ar : w.evidence_summary_en}</span>
      {w.collection_confidence !== 'confirmed' && <span className="small muted">{d.collectionTentative}</span>}
      <span className="small muted">{d.codeBasis}</span>
    </div>
  );
}
