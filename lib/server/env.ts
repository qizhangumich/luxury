import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * Central configuration. Secrets are read from the environment only (in
 * production: a secret manager / KMS-backed env, never the repo). Nothing in
 * this module may be imported by client components.
 */
const stage = process.env.GWV_ENV === 'production' ? 'production' : process.env.GWV_ENV === 'preview' ? 'preview' : 'local';

export const env = {
  /** 'local' (dev/test), 'preview' (hosted, password-protected, demo data only) or 'production'. */
  stage: stage as 'local' | 'preview' | 'production',
  isProduction: stage === 'production',
  /** Private hosted preview: synthetic data, customer sign-up closed, behind PREVIEW_PASSWORD. */
  isPreview: stage === 'preview',
  /** Any hosted stage: real keys required, dev tools and on-screen codes disabled, secure cookies. */
  isHosted: stage !== 'local',
  /** 'pglite' for local/dev/test, 'postgres' for Supabase/Postgres deployments */
  dbDriver: (process.env.GWV_DB_DRIVER ?? 'pglite') as 'pglite' | 'postgres',
  pgliteDir: process.env.GWV_PGLITE_DIR ?? path.resolve(process.cwd(), '.data/pglite'),
  /** Restricted directory holding approved-only derivatives (outside the web root). */
  mediaRoot: process.env.GWV_MEDIA_ROOT ?? path.resolve(process.cwd(), '../gwv-restricted/images'),
  /** Hosted: public bucket holding ONLY approved derivatives of published watches, as <image_key>/<variant>.webp. */
  mediaBaseUrl: process.env.GWV_MEDIA_BASE_URL?.replace(/\/+$/, ''),
  siteUrl: process.env.GWV_SITE_URL ?? 'http://localhost:3000',
  whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN,
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
  whatsappAppSecret: process.env.WHATSAPP_APP_SECRET,
  whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
  anthropicConfigured: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  aiModel: process.env.GWV_AI_MODEL ?? 'claude-opus-5-5',
};

/** Keys are 32-byte base64 values. Dev falls back to deterministic local-only keys. */
export function key(name: 'PII_ENC_KEY' | 'PII_LOOKUP_KEY' | 'OTP_HMAC_KEY'): Buffer {
  const v = process.env[name];
  if (v) {
    const b = Buffer.from(v, 'base64');
    if (b.length !== 32) throw new Error(`${name} must be 32 bytes (base64)`);
    return b;
  }
  if (env.isHosted) throw new Error(`${name} is required outside local development`);
  // Local development only: derived, non-secret keys so synthetic data works out of the box.
  return createHash('sha256').update(`gwv-local-dev:${name}`).digest();
}

export function isDevMessagingStub(): boolean {
  return !env.whatsappAccessToken || !env.whatsappPhoneNumberId;
}
