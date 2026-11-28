/**
 * Private-preview gate helpers, shared by `proxy.ts` and `/preview-login`.
 * Runs on any runtime (Web Crypto only). The cookie holds an HMAC of a fixed label keyed by
 * PREVIEW_PASSWORD, so it never contains the password and changing the password signs everyone out.
 */
export const PREVIEW_COOKIE = 'gwv_preview';
export const PREVIEW_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const enc = new TextEncoder();

export async function previewToken(password: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('gwv-preview-v1')));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

/** Constant-time comparison on SHA-256 digests (timing does not depend on how much matched). */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Only same-site relative paths; anything else (absolute, protocol-relative, odd characters) goes home. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !/^\/(?![/\\])[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/.test(next) || next.startsWith('/preview-login')) return '/';
  return next;
}
