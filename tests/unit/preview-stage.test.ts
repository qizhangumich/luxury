import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Private preview (GWV_ENV=preview): hosted, demo data only. It must behave like
 * production for secrets and dev tooling, and must not collect real customer data.
 */
const KEY = Buffer.alloc(32, 7).toString('base64');

async function loadWith(vars: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return {
    env: await import('@/lib/server/env'),
    customer: await import('@/lib/server/customer'),
  };
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  vi.resetModules();
});

describe('preview stage', () => {
  it('is hosted but not production', async () => {
    const { env } = await loadWith({ GWV_ENV: 'preview' });
    expect(env.env.stage).toBe('preview');
    expect(env.env.isHosted).toBe(true);
    expect(env.env.isProduction).toBe(false);
  });

  it('refuses the derived local keys', async () => {
    const { env } = await loadWith({ GWV_ENV: 'preview', PII_ENC_KEY: undefined });
    expect(() => env.key('PII_ENC_KEY')).toThrow(/required/);
  });

  it('closes customer sign-up before touching the database', async () => {
    const { customer } = await loadWith({ GWV_ENV: 'preview', PII_ENC_KEY: KEY, PII_LOOKUP_KEY: KEY, OTP_HMAC_KEY: KEY });
    const r = await customer.startRegistration(
      { name: 'Synthetic Person', phone: '501234567', region: 'AE', language: 'en', terms: true, marketing: false },
      '203.0.113.9',
    );
    expect(r).toEqual({ ok: false, error: 'preview_closed' });
  });

  it('local development keeps the derived keys and open sign-up path', async () => {
    const { env } = await loadWith({ GWV_ENV: undefined, PII_ENC_KEY: undefined });
    expect(env.env.isHosted).toBe(false);
    expect(env.key('PII_ENC_KEY')).toHaveLength(32);
  });
});
