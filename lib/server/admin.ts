import 'server-only';
import { db, type ServiceRole } from './db';
import { decrypt, newToken, sha256Hex, verifyPassword, verifyTotp } from './crypto';
import { adminSessionHash, clearAdminSession, setAdminSession } from './session';
import { log } from './log';

/**
 * Back office (spec §5, §8.3): password + TOTP MFA, 8h sessions, re-auth for
 * sensitive reveals/exports. Each area calls the database as its own service
 * role, and the database re-validates the admin session and role.
 */
export interface Admin { admin_id: string; display_name: string; roles: string[]; reauth_at: string }

export async function login(email: string, password: string, code: string): Promise<{ ok: boolean; error?: string }> {
  const d = await db();
  const eh = sha256Hex(email.trim().toLowerCase());
  const allowed = await d.as('gw_admin_auth', (q) => q.query<{ ok: boolean }>('select api_admin.login_allowed($1) as ok', [eh]));
  if (!allowed[0]?.ok) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  const [u] = await d.as('gw_admin_auth', (q) =>
    q.query<{ admin_id: string; password_hash: string; totp_secret_ct: Uint8Array | null; mfa_enrolled: boolean; disabled: boolean }>(
      'select * from api_admin.login_material($1)', [email.trim()]));
  const pwOk = u ? await verifyPassword(password, u.password_hash) : await verifyPassword(password, DUMMY_HASH);
  const mfaOk = Boolean(u?.mfa_enrolled && u.totp_secret_ct && verifyTotp(decrypt(u.totp_secret_ct)!, code.trim()));
  if (!u || u.disabled || !pwOk || !mfaOk) {
    await d.as('gw_admin_auth', (q) => q.query('select api_admin.record_failed_login($1)', [eh]));
    return { ok: false, error: 'Invalid credentials or code.' };
  }
  const { token, hash } = newToken();
  await d.as('gw_admin_auth', (q) => q.query('select api_admin.create_session($1, $2, $3)', [u.admin_id, hash, 'mfa']));
  await setAdminSession(token);
  log.info('admin_login', { admin: u.admin_id });
  return { ok: true };
}
// constant-time-ish path for unknown emails
const DUMMY_HASH = 'scrypt$32768$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export async function reauthenticate(password: string, code: string): Promise<boolean> {
  const me = await currentAdmin();
  const s = await adminSessionHash();
  if (!me || !s) return false;
  const d = await db();
  const [u] = await d.as('gw_admin_auth', (q) =>
    q.query<{ password_hash: string; totp_secret_ct: Uint8Array | null }>('select * from api_admin.reauth_material($1)', [s]));
  if (!u || !(await verifyPassword(password, u.password_hash)) || !u.totp_secret_ct || !verifyTotp(decrypt(u.totp_secret_ct)!, code)) {
    return false;
  }
  await d.as('gw_admin_auth', (q) => q.query('select api_admin.reauthenticate($1)', [s]));
  return true;
}

export async function currentAdmin(): Promise<Admin | null> {
  const s = await adminSessionHash();
  if (!s) return null;
  const rows = await (await db()).as('gw_admin_auth', (q) => q.query<Admin>('select * from api_admin.whoami($1)', [s]));
  return rows[0] ?? null;
}

export async function logout() {
  const s = await adminSessionHash();
  if (s) await (await db()).as('gw_admin_auth', (q) => q.query('select api_admin.end_session($1)', [s]));
  await clearAdminSession();
}

/** Run an admin-session-bound call as a specific service role. */
export async function adminCall<T extends object>(role: ServiceRole, sql: string, params: unknown[] = []): Promise<T[]> {
  const s = await adminSessionHash();
  if (!s) throw Object.assign(new Error('no session'), { code: '28000' });
  const d = await db();
  try {
    return await d.as(role, (q) => q.query<T>(sql, [s, ...params]));
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (['42501', '28000', '28P01'].includes(code)) {
      const op = sql.match(/api_\w+\.\w+/)?.[0] ?? 'unknown';
      await d.as('gw_admin_auth', (q) => q.query('select api_admin.record_denied($1, $2, $3)', [s, op, code])).catch(() => undefined);
    }
    throw e;
  }
}

export const hasRole = (a: Admin | null, r: string) => Boolean(a && (a.roles.includes(r) || a.roles.includes('owner')));
