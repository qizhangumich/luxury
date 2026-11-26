'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { claimDrop, createInquiry, declineHold, joinDrop, setMarketing, signOut, startRegistration, verifyCode } from '@/lib/server/customer';
import { publicError } from '@/lib/server/db';
import { t, type Locale } from '@/lib/i18n';
import { recordEvent } from '@/lib/server/catalog';

/** Server actions are POST-only with Next's built-in Origin check (CSRF protection, spec §8.4). */

async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get('x-forwarded-for')?.split(',')[0] ?? h.get('x-real-ip') ?? 'local').trim();
}

const L = (l: string): Locale => (l === 'ar' ? 'ar' : 'en');

export async function registerAction(input: {
  locale: string; name: string; phone: string; region: string; language: string; terms: boolean; marketing: boolean;
}) {
  const r = await startRegistration(
    { name: input.name, phone: input.phone, region: input.region, language: input.language, terms: input.terms, marketing: input.marketing },
    await clientIp(),
  );
  if (r.ok) await recordEvent('drop_signup_started', '/daily-drop');
  return r.ok
    ? { ok: true as const, challengeId: r.challengeId, devCode: r.devCode }
    : { ok: false as const, message: t(L(input.locale)).join.errors[r.error] ?? t(L(input.locale)).join.errors.generic };
}

export async function verifyAction(input: { locale: string; challengeId: string; code: string }) {
  const r = await verifyCode(input.challengeId, input.code.trim());
  if (r.ok) {
    await recordEvent('drop_signup_verified', '/daily-drop');
    revalidatePath(`/${L(input.locale)}`, 'layout');
    return { ok: true as const };
  }
  const e = t(L(input.locale)).join.errors;
  return { ok: false as const, message: e[r.error ?? 'generic'] ?? e.generic };
}

function errMessage(locale: Locale, e: unknown) {
  const code = publicError(e).code;
  if (code === 'not_authenticated') return t(locale).drop.signInFirst;
  return t(locale).join.errors.generic;
}

export async function joinDropAction(locale: string, dropId: string) {
  const l = L(locale);
  try {
    const r = await joinDrop(dropId);
    revalidatePath(`/${l}/daily-drop`);
    return { ok: r === 'registered', message: r === 'registered' ? t(l).drop.registered : t(l).drop.registrationClosed };
  } catch (e) {
    return { ok: false, message: errMessage(l, e) };
  }
}

export async function claimDropAction(locale: string, dropId: string) {
  const l = L(locale);
  try {
    const r = await claimDrop(dropId);
    revalidatePath(`/${l}/daily-drop`);
    revalidatePath(`/${l}/my-reservations`);
    const when = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(l === 'ar' ? 'ar-AE' : 'en-AE', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' }) : '');
    switch (r.result) {
      case 'held': return { ok: true, message: `${t(l).drop.held} ${when(r.hold_expires_at)} (GST)` };
      case 'already_held': return { ok: true, message: `${t(l).drop.alreadyHeld} ${when(r.hold_expires_at)} (GST)` };
      case 'waitlisted': return { ok: true, message: `${t(l).drop.waitlisted} ${r.queue_position}` };
      case 'not_eligible': return { ok: false, message: t(l).drop.notEligible };
      default: return { ok: false, message: t(l).drop.notOpen };
    }
  } catch (e) {
    return { ok: false, message: errMessage(l, e) };
  }
}

export async function declineAction(locale: string, reservationId: string) {
  const l = L(locale);
  try {
    await declineHold(reservationId);
    revalidatePath(`/${l}/my-reservations`);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: errMessage(l, e) };
  }
}

export async function marketingAction(locale: string, granted: boolean) {
  const l = L(locale);
  try {
    await setMarketing(granted);
    revalidatePath(`/${l}/my-reservations`);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: errMessage(l, e) };
  }
}

export async function inquiryAction(locale: string, publicWatchId: string, message: string) {
  const l = L(locale);
  try {
    await createInquiry(publicWatchId, message);
    return { ok: true, message: t(l).watches.inquirySent };
  } catch (e) {
    return { ok: false, message: errMessage(l, e) };
  }
}

export async function signOutAction(locale: string) {
  await signOut();
  revalidatePath(`/${L(locale)}`, 'layout');
  return { ok: true };
}
