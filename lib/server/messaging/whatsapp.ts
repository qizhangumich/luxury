import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env, isDevMessagingStub } from '../env';
import { db } from '../db';
import { decrypt } from '../crypto';
import { log } from '../log';

/**
 * Messaging gateway (spec §4.4 send_customer_message, §6.7). This is the only
 * component that turns an opaque customer id into a WhatsApp destination, and
 * it does so inside the vault boundary (gw_messaging + decryption key). The AI
 * never receives a phone number.
 */
const GRAPH = `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION ?? 'v21.0'}`;

export interface DevOutboxItem { at: string; toMasked: string; template?: string; text: string }
const g = globalThis as unknown as { __gwvOutbox?: DevOutboxItem[] };
/** Non-production only: in-memory outbox so flows can be demonstrated without a WhatsApp account. */
export function devOutbox(): DevOutboxItem[] {
  if (env.isProduction) return [];
  return (g.__gwvOutbox ??= []);
}

async function graphSend(payload: object): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`${GRAPH}/${env.whatsappPhoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.whatsappAccessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  return res.ok ? { ok: true } : { ok: false, error: `http_${res.status}` };
}

function render(body: string, params: Record<string, unknown>): string {
  return body.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params[k] ?? ''));
}

/** Approved-template send (business-initiated messages must use Meta-approved templates). */
export async function sendTemplate(e164: string, templateId: string, lang: 'en' | 'ar', params: Record<string, string>, previewBody: string) {
  if (isDevMessagingStub()) {
    devOutbox().unshift({ at: new Date().toISOString(), toMasked: `•••• ${e164.slice(-4)}`, template: templateId, text: render(previewBody, params) });
    return { ok: true };
  }
  return graphSend({
    to: e164.replace('+', ''),
    type: 'template',
    template: {
      name: templateId,
      language: { code: lang === 'ar' ? 'ar' : 'en' },
      components: Object.keys(params).length
        ? [{ type: 'body', parameters: Object.values(params).map((text) => ({ type: 'text', text })) }]
        : [],
    },
  });
}

/** Free-form reply inside the customer-service window (used for AI/human replies). */
export async function sendText(e164: string, text: string) {
  if (isDevMessagingStub()) {
    devOutbox().unshift({ at: new Date().toISOString(), toMasked: `•••• ${e164.slice(-4)}`, text });
    return { ok: true };
  }
  return graphSend({ to: e164.replace('+', ''), type: 'text', text: { body: text.slice(0, 4000) } });
}

/** Meta webhook signature check (X-Hub-Signature-256), spec §8.4. */
export function verifyWebhookSignature(rawBody: string, header: string | null): boolean {
  if (!env.whatsappAppSecret || !header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', env.whatsappAppSecret).update(rawBody).digest('hex'));
  const got = Buffer.from(header.slice(7));
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Drain the outbound queue: consent re-checked in SQL, destination decrypted only here. */
export async function processOutboundQueue(limit = 20) {
  const d = await db();
  const items = await d.as('gw_messaging', (q) =>
    q.query<{ message_id: string; customer_id: string; template_id: string; purpose: string; params: Record<string, string>; language: 'en' | 'ar'; body: string; phone_ct: Uint8Array }>(
      'select * from api_messaging.claim_outbound($1)', [limit]),
  );
  if (!items.length) return 0;
  for (const m of items) {
    let ok = false; let err: string | undefined;
    try {
      const phone = decrypt(m.phone_ct);
      if (!phone) throw Object.assign(new Error('no destination'), { code: 'no_destination' });
      ({ ok, error: err } = await sendTemplate(phone, m.template_id, m.language, m.params ?? {}, m.body));
    } catch (e) {
      err = (e as { code?: string }).code ?? 'send_error';
      log.error('outbound_send_failed', e, { message_id: m.message_id });
    }
    await d.as('gw_messaging', (q) => q.query('select api_messaging.mark_outbound($1, $2, $3)', [m.message_id, ok, err ?? null]));
  }
  return items.length;
}
