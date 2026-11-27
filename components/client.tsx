'use client';

import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AED_PER_UNIT, CURRENCIES, RATES_AS_OF, formatMoney, type Currency } from '@/lib/currency';

/* --------------------------------------------------------------- mobile menu */
export function MenuToggle({ label }: { label: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.getElementById('site-nav')?.classList.toggle('open', open);
  }, [open]);
  return (
    <button className="chip menu-btn" aria-expanded={open} aria-controls="site-nav" onClick={() => setOpen((o) => !o)}>
      {label}
    </button>
  );
}

/* --------------------------------------------------------------- currency */
function readCurrency(): Currency {
  try {
    const v = localStorage.getItem('gwv_currency');
    return (CURRENCIES as readonly string[]).includes(v ?? '') ? (v as Currency) : 'AED';
  } catch {
    return 'AED';
  }
}

export function CurrencySelect({ label }: { label: string }) {
  const [cur, setCur] = useState<Currency>('AED');
  useEffect(() => setCur(readCurrency()), []);
  return (
    <label className="chip" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <span className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{label}</span>
      <select
        aria-label={label}
        value={cur}
        onChange={(e) => {
          const v = e.target.value as Currency;
          setCur(v);
          try { localStorage.setItem('gwv_currency', v); } catch { /* storage unavailable */ }
          window.dispatchEvent(new Event('gwv-currency'));
        }}
        style={{ border: 0, background: 'transparent', cursor: 'pointer' }}
      >
        {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  );
}

/** Binding price is AED. Other GCC currencies are shown as labelled indicative conversions. */
export function Price({ aed, locale, className, strike }: { aed: number; locale: 'en' | 'ar'; className?: string; strike?: boolean }) {
  const [cur, setCur] = useState<Currency>('AED');
  useEffect(() => {
    const on = () => setCur(readCurrency());
    on();
    window.addEventListener('gwv-currency', on);
    return () => window.removeEventListener('gwv-currency', on);
  }, []);
  const main = formatMoney(aed, 'AED', locale);
  return (
    <span className={className}>
      <span className={strike ? 'price-ref num' : 'num'}>{main}</span>
      {cur !== 'AED' && (
        <span className="indicative num" style={{ display: 'block', fontFamily: 'var(--font-body)', marginTop: 4 }}>
          ≈ {formatMoney(aed / AED_PER_UNIT[cur], cur, locale)} {locale === 'ar' ? `(تقريبي، ${RATES_AS_OF})` : `(indicative, ${RATES_AS_OF})`}
        </span>
      )}
    </span>
  );
}

/* --------------------------------------------------------------- countdown (real timestamps only) */
export function Countdown({ target, labels }: { target: string; labels: [string, string, string] }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const ms = Math.max(0, new Date(target).getTime() - (now ?? new Date(target).getTime()));
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000), s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <div className="countdown num" role="timer" aria-live="off" dir="ltr">
      <div><b>{now === null ? '--' : pad(h)}</b><span>{labels[0]}</span></div>
      <div><b>{now === null ? '--' : pad(m)}</b><span>{labels[1]}</span></div>
      <div><b>{now === null ? '--' : pad(s)}</b><span>{labels[2]}</span></div>
    </div>
  );
}

/* --------------------------------------------------------------- generic server-action form */
export function ActionButton({
  action, label, className = 'btn', confirmText,
}: { action: () => Promise<{ message?: string; ok?: boolean } | void>; label: string; className?: string; confirmText?: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div>
      <button
        className={className}
        disabled={pending}
        onClick={() => {
          if (confirmText && !window.confirm(confirmText)) return;
          start(async () => {
            const r = await action();
            if (r?.message) setMsg({ ok: r.ok !== false, text: r.message });
          });
        }}
      >
        {pending ? '…' : label}
      </button>
      {msg && <p className={`alert ${msg.ok ? 'ok' : 'err'}`} role="status">{msg.text}</p>}
    </div>
  );
}

/* --------------------------------------------------------------- nav + language switch (path-aware) */

export function NavLinks({ locale, links }: { locale: 'en' | 'ar'; links: Array<[string, string]> }) {
  const path = (usePathname() ?? '').replace(/^\/(en|ar)/, '');
  return (
    <>
      {links.map(([href, label]) => (
        <Link key={href} href={`/${locale}${href}`} aria-current={path.startsWith(href) ? 'page' : undefined}>{label}</Link>
      ))}
    </>
  );
}

export function LangSwitch({ locale, label }: { locale: 'en' | 'ar'; label: string }) {
  const path = (usePathname() ?? '').replace(/^\/(en|ar)/, '');
  const other = locale === 'en' ? 'ar' : 'en';
  return <Link className="chip" href={`/${other}${path}`} hrefLang={other} lang={other}>{label}</Link>;
}

/* --------------------------------------------------------------- tabbed horizontal rail (scroll-snap, no autoplay) */
export function Rail({ groups, heading, prevLabel, nextLabel }: {
  groups: Array<{ label: string; content: ReactNode }>; heading?: ReactNode; prevLabel: string; nextLabel: string;
}) {
  const [active, setActive] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const move = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    el.scrollBy({ left: dir * (rtl ? -1 : 1) * el.clientWidth * 0.9, behavior: 'smooth' });
  };
  useEffect(() => { track.current?.scrollTo({ left: 0 }); }, [active]);
  const arrow = (d: string) => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>;
  return (
    <div className="rail">
      <div className={`rail-head${heading ? '' : ' solo'}`}>
        {heading ?? null}
        <div className="rail-nav">
          <button type="button" aria-label={prevLabel} onClick={() => move(-1)}>{arrow('M10 3 5 8l5 5')}</button>
          <button type="button" aria-label={nextLabel} onClick={() => move(1)}>{arrow('M6 3l5 5-5 5')}</button>
        </div>
      </div>
      {groups.length > 1 && (
        <div className="tabs" role="tablist">
          {groups.map((g, i) => (
            <button key={g.label} role="tab" type="button" aria-selected={i === active} onClick={() => setActive(i)}>{g.label}</button>
          ))}
        </div>
      )}
      <div className="rail-track" ref={track} role={groups.length > 1 ? 'tabpanel' : undefined}>{groups[active]?.content}</div>
    </div>
  );
}
