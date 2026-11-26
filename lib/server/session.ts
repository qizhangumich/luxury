import 'server-only';
import { cookies } from 'next/headers';
import { env } from './env';
import { tokenHash } from './crypto';

/**
 * Opaque bearer sessions. The cookie carries a random token; the database
 * stores only sha256(token). Customer and admin sessions are separate cookies,
 * both httpOnly + SameSite; admin is Strict.
 */
const CUSTOMER = 'gwv_c';
const ADMIN = 'gwv_a';

export async function setCustomerSession(token: string) {
  (await cookies()).set(CUSTOMER, token, {
    httpOnly: true, secure: env.isProduction, sameSite: 'lax', path: '/', maxAge: 14 * 24 * 3600,
  });
}
export async function customerSessionHash(): Promise<Buffer | null> {
  const v = (await cookies()).get(CUSTOMER)?.value;
  return v && /^[A-Za-z0-9_-]{43}$/.test(v) ? tokenHash(v) : null;
}
export async function clearCustomerSession() {
  (await cookies()).delete(CUSTOMER);
}

export async function setAdminSession(token: string) {
  (await cookies()).set(ADMIN, token, {
    httpOnly: true, secure: env.isProduction, sameSite: 'strict', path: '/', maxAge: 8 * 3600,
  });
}
export async function adminSessionHash(): Promise<Buffer | null> {
  const v = (await cookies()).get(ADMIN)?.value;
  return v && /^[A-Za-z0-9_-]{43}$/.test(v) ? tokenHash(v) : null;
}
export async function clearAdminSession() {
  (await cookies()).delete(ADMIN);
}
