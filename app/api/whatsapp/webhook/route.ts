import { timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/server/env';
import { verifyWebhookSignature } from '@/lib/server/messaging/whatsapp';
import { handleInboundText } from '@/lib/server/messaging/conversation';
import { log } from '@/lib/server/log';

/** Meta WhatsApp Business Platform webhook (spec §7, §8.4). */
export const dynamic = 'force-dynamic';

// Subscription handshake
export async function GET(req: Request) {
  const u = new URL(req.url);
  const token = u.searchParams.get('hub.verify_token') ?? '';
  const expected = env.whatsappVerifyToken ?? '';
  const ok = expected.length > 0 && token.length === expected.length && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  if (u.searchParams.get('hub.mode') === 'subscribe' && ok) {
    return new Response(u.searchParams.get('hub.challenge') ?? '', { status: 200 });
  }
  return new Response('Forbidden', { status: 403 });
}

const seen = new Map<string, number>(); // idempotency for Meta retries

interface WaMessage { id: string; from: string; type: string; text?: { body: string } }

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhookSignature(raw, req.headers.get('x-hub-signature-256'))) {
    log.warn('whatsapp_bad_signature');
    return new Response('Unauthorized', { status: 401 });
  }
  let body: { entry?: Array<{ changes?: Array<{ value?: { messages?: WaMessage[] } }> }> };
  try { body = JSON.parse(raw); } catch { return new Response('Bad request', { status: 400 }); }

  const messages = body.entry?.flatMap((e) => e.changes?.flatMap((c) => c.value?.messages ?? []) ?? []) ?? [];
  const now = Date.now();
  for (const [k, t] of seen) if (now - t > 3_600_000) seen.delete(k);

  for (const m of messages) {
    if (seen.has(m.id)) continue;
    seen.set(m.id, now);
    if (!/^\d{8,15}$/.test(m.from)) continue;
    const e164 = `+${m.from}`;
    try {
      if (m.type === 'text' && m.text?.body) {
        await handleInboundText(e164, m.text.body);
      } else {
        // media/voice/location are not processed by the AI (minimisation); ask for text or route to a human
        await handleInboundText(e164, '[non-text message received]');
      }
    } catch (e) {
      log.error('whatsapp_inbound_failed', e, { message: m.id });
    }
  }
  return new Response('OK', { status: 200 });
}
