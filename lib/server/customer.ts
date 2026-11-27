import 'server-only';
import { z } from 'zod';
import { db, publicError } from './db';
import { encrypt, newOtpCode, newToken, otpHash, phoneLookup, sha256Hex } from './crypto';
import { GCC_REGIONS, redact, toE164 } from './redact';
import { env, isDevMessagingStub } from './env';
import { sendTemplate } from './messaging/whatsapp';
import { customerSessionHash, setCustomerSession, clearCustomerSession } from './session';
import { log } from './log';

/** Customer flows (spec §6). Runs as gw_customer; identity never leaves the vault in clear. */

export const TERMS_VERSION = '2026-11-26';

const RegistrationInput = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().trim().min(6).max(24),
  region: z.enum(GCC_REGIONS as [string, ...string[]]),
  language: z.enum(['en', 'ar']),
  terms: z.literal(true),
  marketing: z.boolean(),
});

// Per-process sliding window for anonymous abuse control (DB enforces per-number limits too).
const hits = new Map<string, number[]>();
export function ipAllowed(ip: string, max = 10, windowMs = 15 * 60_000): boolean {
  const k = sha256Hex(ip);
  const now = Date.now();
  const arr = (hits.get(k) ?? []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(k, arr);
  return arr.length <= max;
}

export type StartResult =
  | { ok: true; challengeId: string; devCode?: string }
  | { ok: false; error: 'phone' | 'name' | 'terms' | 'rate_limited' | 'generic' | 'preview_closed' };

export async function startRegistration(raw: unknown, ip: string): Promise<StartResult> {
  if (!ipAllowed(ip)) return { ok: false, error: 'rate_limited' };
  const p = RegistrationInput.safeParse(raw);
  if (!p.success) {
    const field = p.error.issues[0]?.path[0];
    return { ok: false, error: field === 'terms' ? 'terms' : field === 'name' ? 'name' : 'phone' };
  }
  // Private preview: never collect real phone numbers or names (synthetic data only outside production).
  if (env.isPreview) return { ok: false, error: 'preview_closed' };
  const e164 = toE164(p.data.phone, p.data.region as never);
  if (!e164) return { ok: false, error: 'phone' };
  // a name containing digits/emails is rejected rather than stored
  if (redact(p.data.name).found.length) return { ok: false, error: 'name' };

  const code = newOtpCode();
  try {
    const rows = await (await db()).as('gw_customer', (q) =>
      q.query<{ id: string }>(
        'select api_customer.start_registration($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
        [phoneLookup(e164), encrypt(e164), e164.slice(-4), encrypt(p.data.name), p.data.language, p.data.region,
         p.data.marketing, TERMS_VERSION, otpHash('otp', code)],
      ),
    );
    const challengeId = rows[0].id;
    const body = p.data.language === 'ar'
      ? 'رمز التحقق الخاص بك في Gulf Watch Vault هو {{code}}.'
      : 'Your Gulf Watch Vault verification code is {{code}}.';
    await sendTemplate(e164, 'otp_code', p.data.language, { code }, body);
    log.info('registration_started', { challenge: challengeId });
    // Only when WhatsApp is not configured AND running locally: show the code on screen for testing.
    return { ok: true, challengeId, devCode: !env.isHosted && isDevMessagingStub() ? code : undefined };
  } catch (e) {
    const pe = publicError(e);
    log.error('registration_failed', e);
    return { ok: false, error: pe.code === 'rate_limited' ? 'rate_limited' : 'generic' };
  }
}

export async function verifyCode(challengeId: string, code: string): Promise<{ ok: boolean; error?: string }> {
  if (!/^[0-9a-f-]{36}$/.test(challengeId) || !/^\d{6}$/.test(code)) return { ok: false, error: 'invalid_code' };
  const { token, hash } = newToken();
  try {
    const rows = await (await db()).as('gw_customer', (q) =>
      q.query<{ customer_id: string | null }>('select api_customer.verify_otp($1, $2, $3) as customer_id',
        [challengeId, otpHash('otp', code), hash]),
    );
    if (!rows[0]?.customer_id) return { ok: false, error: 'invalid_code' };
    await setCustomerSession(token);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: publicError(e).code === 'not_authenticated' ? 'invalid_code' : 'generic' };
  }
}

export interface Me { customer_id: string; language: 'en' | 'ar'; verified: boolean; marketing_opt_in: boolean; phone_last4: string }

export async function currentCustomer(): Promise<Me | null> {
  const s = await customerSessionHash();
  if (!s) return null;
  try {
    const rows = await (await db()).as('gw_customer', (q) => q.query<Me>('select * from api_customer.me($1)', [s]));
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

async function withSession<T>(fn: (s: Buffer) => Promise<T>): Promise<T> {
  const s = await customerSessionHash();
  if (!s) throw Object.assign(new Error('no session'), { code: '28000' });
  return fn(s);
}

export async function joinDrop(dropId: string) {
  return withSession(async (s) => {
    const r = await (await db()).as('gw_customer', (q) => q.query<{ r: string }>('select api_customer.join_drop($1, $2) as r', [s, dropId]));
    return r[0].r;
  });
}

export async function claimDrop(dropId: string) {
  return withSession(async (s) => {
    const r = await (await db()).as('gw_customer', (q) =>
      q.query<{ result: string; reservation_id: string | null; hold_expires_at: string | null; queue_position: number | null }>(
        'select * from api_customer.claim_drop($1, $2)', [s, dropId]));
    return r[0];
  });
}

export async function declineHold(reservationId: string) {
  return withSession(async (s) =>
    (await db()).as('gw_customer', (q) => q.query('select api_customer.decline_hold($1, $2)', [s, reservationId])));
}

export async function myReservations() {
  return withSession(async (s) => (await db()).as('gw_customer', async (q) => ({
    reservations: await q.query<{ reservation_id: string; public_watch_id: string; status: string; quoted_price_aed: string | null;
      quote_expires_at: string | null; hold_expires_at: string | null; order_status: string | null; delivery_estimate: string | null; created_at: string }>(
      'select * from api_customer.my_reservations($1)', [s]),
    entries: await q.query<{ drop_id: string; drop_date: string; public_watch_id: string; status: string; queue_position: number | null }>(
      'select * from api_customer.my_drop_entries($1)', [s]),
  })));
}

export async function setMarketing(granted: boolean) {
  return withSession(async (s) =>
    (await db()).as('gw_customer', (q) => q.query('select api_customer.set_marketing_consent($1, $2, $3)', [s, granted, 'web_form'])));
}

export async function createInquiry(publicWatchId: string | null, message: string) {
  const clean = message.trim().slice(0, 1500);
  if (clean.length < 3) throw Object.assign(new Error('empty'), { code: '22023' });
  const summary = redact(clean).text.slice(0, 1000);
  return withSession(async (s) =>
    (await db()).as('gw_customer', (q) =>
      q.query('select api_customer.create_inquiry($1, $2, $3, $4)', [s, publicWatchId, summary, encrypt(clean)])));
}

export async function signOut() {
  const s = await customerSessionHash();
  if (s) await (await db()).as('gw_customer', (q) => q.query('select api_customer.end_session($1)', [s])).catch(() => undefined);
  await clearCustomerSession();
}
