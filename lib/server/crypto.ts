import 'server-only';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { key } from './env';

/**
 * Field-level application encryption for the Customer Privacy Vault (spec §8.1).
 * AES-256-GCM; ciphertext layout: [1 byte version][12 byte IV][16 byte tag][ciphertext].
 * In production the data key comes from KMS (envelope encryption); version byte
 * allows rotation (decrypt with old key, re-encrypt with new).
 */
const VERSION = 1;

export function encrypt(plain: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key('PII_ENC_KEY'), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
}

export function decrypt(blob: Uint8Array | null | undefined): string | null {
  if (!blob) return null;
  const b = Buffer.from(blob);
  if (b[0] !== VERSION) throw new Error('unknown ciphertext version');
  const d = createDecipheriv('aes-256-gcm', key('PII_ENC_KEY'), b.subarray(1, 13));
  d.setAuthTag(b.subarray(13, 29));
  return Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
}

/** Keyed lookup token for phone search (not a plain hash: phone space is enumerable). */
export function phoneLookup(e164: string): Buffer {
  return createHmac('sha256', key('PII_LOOKUP_KEY')).update(e164).digest();
}

export function otpHash(challengeScope: string, code: string): Buffer {
  return createHmac('sha256', key('OTP_HMAC_KEY')).update(`${challengeScope}:${code}`).digest();
}

export function newOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Opaque bearer token (cookie) and the hash stored in the database. */
export function newToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: tokenHash(token) };
}
export function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

// ------------------------------------------------------------------ admin passwords (scrypt)
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = await scryptAsync(pw, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const dk = await scryptAsync(pw, Buffer.from(salt, 'base64'), 32, { ...SCRYPT, N: Number(n) });
  const expected = Buffer.from(hash, 'base64');
  return expected.length === dk.length && timingSafeEqual(expected, dk);
}

// ------------------------------------------------------------------ TOTP (RFC 6238) for admin MFA
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string {
  return Array.from(randomBytes(20), (b) => B32[b % 32]).join('');
}
function base32Decode(s: string): Buffer {
  let bits = '';
  for (const ch of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret: string, at = Date.now(), step = 30): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / step)));
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}
export function verifyTotp(secret: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const now = Date.now();
  return [-30_000, 0, 30_000].some((d) => {
    const expect = Buffer.from(totp(secret, now + d));
    return timingSafeEqual(expect, Buffer.from(code));
  });
}
