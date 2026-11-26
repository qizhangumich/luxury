'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { claimDropAction, declineAction, inquiryAction, joinDropAction, marketingAction, registerAction, signOutAction, verifyAction } from '@/app/[locale]/actions';
import { dictionaries, type Locale } from '@/lib/i18n';

const REGIONS: Array<[string, string, string]> = [
  ['AE', 'United Arab Emirates', 'الإمارات العربية المتحدة'], ['SA', 'Saudi Arabia', 'المملكة العربية السعودية'],
  ['QA', 'Qatar', 'قطر'], ['KW', 'Kuwait', 'الكويت'], ['BH', 'Bahrain', 'البحرين'], ['OM', 'Oman', 'عُمان'],
];

/** Minimal registration + WhatsApp OTP (spec §6 steps 1–5). Marketing consent is a separate, unticked box. */
export function JoinForm({ locale }: { locale: Locale }) {
  const d = dictionaries[locale].join;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [step, setStep] = useState<'form' | 'code'>('form');
  const [challenge, setChallenge] = useState('');
  const [devCode, setDevCode] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);

  if (step === 'code') {
    return (
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          const code = String(new FormData(e.currentTarget).get('code') ?? '');
          start(async () => {
            const r = await verifyAction({ locale, challengeId: challenge, code });
            if (r.ok) router.refresh(); else setError(r.message);
          });
        }}
      >
        <p className="alert ok">{d.sent}</p>
        {devCode && <p className="alert dev">{d.devCode} <b className="num">{devCode}</b></p>}
        <div className="field">
          <label htmlFor="code">{d.code}</label>
          <input id="code" name="code" className="input num" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required dir="ltr" />
        </div>
        {error && <p className="alert err" role="alert">{error}</p>}
        <button className="btn" disabled={pending}>{pending ? '…' : d.verify}</button>
      </form>
    );
  }

  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setError(null);
        start(async () => {
          const r = await registerAction({
            locale, name: String(f.get('name') ?? ''), phone: String(f.get('phone') ?? ''), region: String(f.get('region') ?? 'AE'),
            language: String(f.get('language') ?? locale), terms: f.get('terms') === 'on', marketing: f.get('marketing') === 'on',
          });
          if (r.ok) { setChallenge(r.challengeId); setDevCode(r.devCode); setStep('code'); } else setError(r.message);
        });
      }}
    >
      <h3 className="display" style={{ marginBottom: 8 }}>{d.title}</h3>
      <p className="muted small" style={{ marginTop: 0 }}>{d.intro}</p>
      <div className="field">
        <label htmlFor="name">{d.name}</label>
        <input id="name" name="name" className="input" autoComplete="name" maxLength={80} required />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 12 }}>
        <div className="field">
          <label htmlFor="region">{d.region}</label>
          <select id="region" name="region" className="input" defaultValue="AE">
            {REGIONS.map(([c, en, ar]) => <option key={c} value={c}>{locale === 'ar' ? ar : en}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="phone">{d.phone}</label>
          <input id="phone" name="phone" className="input num" type="tel" inputMode="tel" autoComplete="tel" placeholder="+971 50 123 4567" required dir="ltr" />
        </div>
      </div>
      <div className="field">
        <label htmlFor="language">{d.language}</label>
        <select id="language" name="language" className="input" defaultValue={locale}>
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </select>
      </div>
      <label className="check"><input type="checkbox" name="terms" required /> <span>{d.terms}</span></label>
      <label className="check"><input type="checkbox" name="marketing" /> <span>{d.marketing}</span></label>
      {error && <p className="alert err" role="alert">{error}</p>}
      <button className="btn" disabled={pending}>{pending ? '…' : d.send}</button>
    </form>
  );
}

function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) =>
    start(async () => {
      const r = await fn();
      if (r.message) setMsg({ ok: r.ok, text: r.message });
      router.refresh();
    });
  return { pending, msg, run };
}

export function DropButtons({ locale, dropId, mode }: { locale: Locale; dropId: string; mode: 'register' | 'claim' | 'registered' }) {
  const d = dictionaries[locale].drop;
  const { pending, msg, run } = useAction();
  return (
    <div>
      {mode === 'register' && <button className="btn gold" disabled={pending} onClick={() => run(() => joinDropAction(locale, dropId))}>{pending ? '…' : d.register}</button>}
      {mode === 'registered' && <p className="state-pill">{d.registered}</p>}
      {mode === 'claim' && <button className="btn gold" disabled={pending} onClick={() => run(() => claimDropAction(locale, dropId))}>{pending ? '…' : d.claim}</button>}
      {msg && <p className={`alert ${msg.ok ? 'ok' : 'err'}`} role="status" style={{ color: msg.ok ? undefined : undefined }}>{msg.text}</p>}
    </div>
  );
}

export function DeclineButton({ locale, reservationId }: { locale: Locale; reservationId: string }) {
  const { pending, run } = useAction();
  return (
    <button className="btn ghost sm" disabled={pending} onClick={() => {
      if (window.confirm(dictionaries[locale].mine.decline + '?')) run(() => declineAction(locale, reservationId));
    }}>{dictionaries[locale].mine.decline}</button>
  );
}

export function MarketingToggle({ locale, on }: { locale: Locale; on: boolean }) {
  const d = dictionaries[locale].mine;
  const { pending, run } = useAction();
  return (
    <button className="btn ghost sm" disabled={pending} onClick={() => run(() => marketingAction(locale, !on))}>
      {on ? d.toggleOff : d.toggleOn}
    </button>
  );
}

export function SignOutButton({ locale }: { locale: Locale }) {
  const { pending, run } = useAction();
  return <button className="btn ghost sm" disabled={pending} onClick={() => run(() => signOutAction(locale))}>{dictionaries[locale].mine.signOut}</button>;
}

export function InquiryForm({ locale, publicWatchId }: { locale: Locale; publicWatchId: string }) {
  const d = dictionaries[locale].watches;
  const { pending, msg, run } = useAction();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const message = String(new FormData(e.currentTarget).get('message') ?? '');
      run(() => inquiryAction(locale, publicWatchId, message));
    }}>
      <div className="field">
        <label htmlFor="message">{d.inquire}</label>
        <textarea id="message" name="message" className="input" rows={3} maxLength={1500} placeholder={d.inquiryPlaceholder} required />
      </div>
      <button className="btn" disabled={pending}>{pending ? '…' : d.inquire}</button>
      {msg && <p className={`alert ${msg.ok ? 'ok' : 'err'}`} role="status">{msg.text}</p>}
    </form>
  );
}
