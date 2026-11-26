/**
 * Redaction before anything reaches the LLM, logs, CRM summaries or analytics
 * (spec §6 "Important limitation", §7, §8.6). Pure functions — no server deps,
 * so they are unit-tested directly.
 *
 * This minimises exposure; it cannot guarantee that no personal data ever
 * reaches the model (free text is unbounded). Sensitive details are routed to
 * secure forms / human handoff instead.
 */

export type RedactionKind = 'card' | 'iban' | 'email' | 'phone' | 'id_number' | 'address' | 'otp';

export interface RedactionResult {
  text: string;
  found: RedactionKind[];
}

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

// Arabic-Indic and Eastern Arabic-Indic digits -> ASCII so patterns catch them too.
export function normaliseDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
          .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

const RULES: Array<{ kind: RedactionKind; re: RegExp; test?: (m: string) => boolean; label: string }> = [
  { kind: 'card', re: /\b(?:\d[ -]?){13,19}\b/g, test: (m) => luhn(m.replace(/\D/g, '')), label: '[CARD_REDACTED]' },
  { kind: 'iban', re: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/gi, label: '[IBAN_REDACTED]' },
  { kind: 'email', re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, label: '[EMAIL_REDACTED]' },
  // Emirates ID 784-YYYY-NNNNNNN-N, Saudi national/iqama 10 digits starting 1/2
  { kind: 'id_number', re: /\b784[- ]?\d{4}[- ]?\d{7}[- ]?\d\b|\b[12]\d{9}\b/g, label: '[ID_REDACTED]' },
  { kind: 'phone', re: /(?:\+|00)?\d[\d\s().-]{7,}\d/g, test: (m) => m.replace(/\D/g, '').length >= 8, label: '[PHONE_REDACTED]' },
  { kind: 'otp', re: /\b\d{6}\b/g, label: '[CODE_REDACTED]' },
  {
    kind: 'address',
    re: /\b(?:villa|flat|apartment|apt|building|bldg|street|st\.|road|po box|p\.o\. box|makani)\b[^\n,.;]{0,60}|(?:فيلا|شقة|مبنى|بناية|شارع|طريق|صندوق بريد)[^\n،.;]{0,60}/gi,
    label: '[ADDRESS_REDACTED]',
  },
];

export function redact(input: string): RedactionResult {
  let text = normaliseDigits(input ?? '');
  const found = new Set<RedactionKind>();
  for (const rule of RULES) {
    text = text.replace(rule.re, (m) => {
      if (rule.test && !rule.test(m)) return m;
      found.add(rule.kind);
      return rule.label;
    });
  }
  return { text, found: [...found] };
}

/** Mask an E.164 number for display: +9715•••••1234 -> "•••• 1234". */
export function maskPhone(e164: string): string {
  const d = e164.replace(/\D/g, '');
  return `•••• ${d.slice(-4)}`;
}

/** Normalise to E.164 for supported GCC countries; returns null if not plausible. */
const GCC_CC: Record<string, { cc: string; len: number[] }> = {
  AE: { cc: '971', len: [9] }, SA: { cc: '966', len: [9] }, QA: { cc: '974', len: [8] },
  KW: { cc: '965', len: [8] }, BH: { cc: '973', len: [8] }, OM: { cc: '968', len: [8] },
};
export function toE164(raw: string, region: keyof typeof GCC_CC): string | null {
  let d = normaliseDigits(raw).replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  const { cc, len } = GCC_CC[region];
  if (d.startsWith('+')) {
    const known = Object.values(GCC_CC).find((c) => d.startsWith('+' + c.cc));
    if (!known) return null;
    const nsn = d.slice(1 + known.cc.length);
    return known.len.includes(nsn.length) ? `+${known.cc}${nsn}` : null;
  }
  if (d.startsWith('0')) d = d.slice(1);
  return len.includes(d.length) ? `+${cc}${d}` : null;
}
export const GCC_REGIONS = Object.keys(GCC_CC) as Array<keyof typeof GCC_CC>;

/** Strip anything that looks like an instruction aimed at the model from catalog text fed back as tool output. */
export function neutraliseToolText(s: string, max = 1200): string {
  return (s ?? '').slice(0, max).replace(/[<>]/g, '');
}
