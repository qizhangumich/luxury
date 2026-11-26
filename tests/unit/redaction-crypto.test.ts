import { describe, expect, it } from 'vitest';
import { maskPhone, redact, toE164 } from '../../lib/server/redact';
import { decrypt, encrypt, hashPassword, phoneLookup, totp, verifyPassword, verifyTotp, newTotpSecret } from '../../lib/server/crypto';
import { validateSeoDraft } from '../../lib/seo-validate';

describe('redaction before LLM / logs', () => {
  it.each([
    ['Call me on +971 50 123 4567', '[PHONE_REDACTED]'],
    ['رقمي ٠٥٠١٢٣٤٥٦٧', '[PHONE_REDACTED]'],
    ['card 4242 4242 4242 4242 exp 12/29', '[CARD_REDACTED]'],
    ['email me at someone@example.com', '[EMAIL_REDACTED]'],
    ['IBAN AE07 0331 2345 6789 0123 456', '[IBAN_REDACTED]'],
    ['Emirates ID 784-1990-1234567-1', '[ID_REDACTED]'],
    ['Villa 12, Street 5, Jumeirah', '[ADDRESS_REDACTED]'],
    ['فيلا ١٢ شارع الوصل', '[ADDRESS_REDACTED]'],
  ])('%s', (input, marker) => {
    const r = redact(input);
    expect(r.text).toContain(marker);
  });

  it('keeps watch references and ordinary text', () => {
    const r = redact('Is the 9800 SC SYN DEMO still available in Dubai?');
    expect(r.text).toContain('9800 SC SYN DEMO');
    expect(r.found).toEqual([]);
  });

  it('normalises GCC numbers', () => {
    expect(toE164('050 123 4567', 'AE')).toBe('+971501234567');
    expect(toE164('+966 5 1234 5678', 'AE')).toBe('+966512345678');
    expect(toE164('5555 1234', 'QA')).toBe('+97455551234');
    expect(toE164('123', 'AE')).toBeNull();
    expect(maskPhone('+971501234567')).toBe('•••• 4567');
  });
});

describe('field encryption & keyed lookup', () => {
  it('round-trips and is non-deterministic', () => {
    const a = encrypt('+971501234567');
    const b = encrypt('+971501234567');
    expect(Buffer.compare(a, b)).not.toBe(0);
    expect(decrypt(a)).toBe('+971501234567');
  });
  it('detects tampering', () => {
    const a = encrypt('secret');
    a[a.length - 1] ^= 1;
    expect(() => decrypt(a)).toThrow();
  });
  it('lookup token is keyed and stable', () => {
    expect(phoneLookup('+971501234567').equals(phoneLookup('+971501234567'))).toBe(true);
    expect(phoneLookup('+971501234567').toString('hex')).not.toBe(require('node:crypto').createHash('sha256').update('+971501234567').digest('hex'));
  });
  it('passwords and TOTP', async () => {
    const h = await hashPassword('correct horse');
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    const s = newTotpSecret();
    expect(verifyTotp(s, totp(s))).toBe(true);
    expect(verifyTotp(s, '000000') && totp(s) !== '000000').toBe(false);
  });
});

describe('SEO factual validation', () => {
  const facts = { reference: '9800 SC SYN DEMO', collection: 'Long Island', allowedTerms: [] };
  it('accepts factual copy', () => {
    expect(validateSeoDraft('A Franck Muller Long Island wristwatch, reference 9800 SC SYN DEMO, with specifications confirmed for the individual piece before sale.', facts).passed).toBe(true);
  });
  it.each([
    'Authorised dealer price! Franck Muller 9800 SC SYN DEMO with full warranty and box and papers.',
    'Rated ★★★★★ by 200 reviews — Franck Muller 9800 SC SYN DEMO now only AED 25,000.',
    'Hurry, only 1 left! Franck Muller reference 9800 SC SYN DEMO brand new and certified.',
  ])('rejects unsupported claims: %s', (t) => {
    expect(validateSeoDraft(t, facts).passed).toBe(false);
  });
});
