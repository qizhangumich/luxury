import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { db } from '../db';
import { encrypt, newToken, phoneLookup } from '../crypto';
import { redact } from '../redact';
import { env } from '../env';
import { log } from '../log';
import { fallbackReply, runAssistant } from '../ai/assistant';
import { processOutboundQueue, sendText } from './whatsapp';

/**
 * Inbound WhatsApp pipeline (spec §6.7, §7):
 *   sender number --(HMAC lookup, messaging role)--> opaque conversation session
 *   raw text --(encrypt)--> pdz_customer.conversation_archive (if a verified customer)
 *   raw text --(redact)--> LLM, which only holds the opaque session via the tool dispatcher
 * The phone number stays in this function; it is never placed in model context,
 * tool arguments, logs or analytics.
 */
const STOP_WORDS = /^\s*(stop|unsubscribe|إيقاف|ايقاف|الغاء|إلغاء)\s*$/i;
const RETAIN_DAYS = 180; // placeholder: confirm with local counsel (spec §8.11)

interface Conv { token: string; hash: Buffer; customerId: string | null; verified: boolean; language: 'en' | 'ar';
                 history: Anthropic.Beta.BetaMessageParam[]; expires: number }
const g = globalThis as unknown as { __gwvConvs?: Map<string, Conv> };
const convs = (g.__gwvConvs ??= new Map());

async function conversationFor(e164: string): Promise<Conv> {
  const lookup = phoneLookup(e164);
  const k = lookup.toString('hex');
  const now = Date.now();
  const existing = convs.get(k);
  if (existing && existing.expires > now) return existing;
  const { token, hash } = newToken();
  const rows = await (await db()).as('gw_messaging', (q) =>
    q.query<{ customer_id: string; verified: boolean; language: 'en' | 'ar' }>(
      'select * from api_messaging.open_conversation($1, $2)', [lookup, hash]));
  const c: Conv = {
    token, hash, customerId: rows[0]?.customer_id ?? null, verified: Boolean(rows[0]?.verified),
    language: rows[0]?.language ?? 'en', history: [], expires: now + 29 * 60_000,
  };
  convs.set(k, c);
  return c;
}

export async function handleInboundText(e164: string, text: string): Promise<{ reply: string; tools: Array<{ name: string; denied: boolean }> }> {
  const d = await db();
  if (STOP_WORDS.test(text)) {
    await d.as('gw_messaging', (q) => q.query('select api_messaging.opt_out_by_lookup($1)', [phoneLookup(e164)]));
    const reply = /[؀-ۿ]/.test(text)
      ? 'تم إيقاف رسائل التذكير التسويقية. ستصلك فقط رسائل الخدمة المتعلقة بحجوزاتك.'
      : 'You have been unsubscribed from promotional reminders. You will only receive service messages about your reservations.';
    await sendText(e164, reply);
    return { reply, tools: [] };
  }

  const conv = await conversationFor(e164);
  if (conv.customerId && conv.verified) {
    await d.as('gw_messaging', (q) => q.query('select api_messaging.archive_message($1, $2, $3, $4, $5)',
      [conv.customerId, 'inbound', 'customer', encrypt(text.slice(0, 4000)), RETAIN_DAYS]));
  }
  const red = redact(text.slice(0, 2000));
  const language = /[؀-ۿ]/.test(text) ? 'ar' : conv.language;

  let reply: string;
  let tools: Array<{ name: string; denied: boolean }> = [];
  if (!env.anthropicConfigured) {
    reply = fallbackReply(language);
  } else {
    try {
      const turn = await runAssistant({
        db: d, sessionHash: conv.verified ? conv.hash : null, verified: conv.verified, language,
        history: conv.history.slice(-12), userText: red.text,
      });
      reply = turn.reply;
      tools = turn.toolCalls;
      // keep only redacted text turns in short-lived memory (no tool payloads, no PII)
      conv.history.push({ role: 'user', content: red.text }, { role: 'assistant', content: redact(reply).text });
    } catch (e) {
      log.error('assistant_failed', e);
      reply = fallbackReply(language);
    }
  }
  await sendText(e164, reply);
  if (conv.customerId && conv.verified) {
    await d.as('gw_messaging', (q) => q.query('select api_messaging.archive_message($1, $2, $3, $4, $5)',
      [conv.customerId, 'outbound', 'ai', encrypt(reply), RETAIN_DAYS]));
  }
  await processOutboundQueue().catch((e) => log.error('outbound_queue_failed', e));
  return { reply, tools };
}
