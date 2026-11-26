import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Db } from '../db';
import { neutraliseToolText, redact } from '../redact';

/**
 * AI Interaction Zone tool registry (spec §4.4, §7).
 *
 * - Closed allow-list: the model can only name these tools. Anything else is
 *   denied and audited server-side; there is no SQL, search-everything, export
 *   or "admin" tool to escalate into.
 * - The model NEVER supplies identity. The conversation session (bound to a
 *   verified WhatsApp sender by the messaging service) is injected here, and
 *   the database re-checks ownership on every call.
 * - Every argument is schema-validated (zod) before use; model output is
 *   treated as untrusted input. Free-text arguments are re-redacted.
 * - Tool results are minimal and contain no PII, costs, serials or other
 *   customers' data, because the gw_ai role cannot read any of those.
 */

const nullableStr = (max: number) => z.string().max(max).nullable();

const HANDOFF_REASONS = [
  'payment_or_closing', 'discount_request', 'authenticity_question', 'condition_question', 'complaint_or_return',
  'privacy_request', 'unusual_shipping', 'possible_fraud', 'identity_unclear', 'verification_failed',
  'customer_asked_for_human', 'permission_boundary',
] as const;
const AI_TEMPLATES = ['handoff_ack', 'inquiry_ack', 'secure_form_link'] as const;

const id = z.string().regex(/^gw[a-f0-9]{10}$/);
const uuid = z.string().uuid();

const schemas = {
  list_public_watches: z.object({
    collection: nullableStr(60), material: nullableStr(40), movement: nullableStr(40), available_only: z.boolean().nullable(),
  }).strict(),
  get_public_watch_details: z.object({ public_watch_id: id }).strict(),
  get_approved_offer: z.object({ public_watch_id: id }).strict(),
  get_todays_drop: z.object({}).strict(),
  join_daily_drop: z.object({ drop_id: uuid }).strict(),
  get_my_reservation_status: z.object({ reservation_id: uuid.nullable() }).strict(),
  create_customer_inquiry: z.object({ public_watch_id: id.nullable(), summary: z.string().min(3).max(600) }).strict(),
  request_human_handoff: z.object({
    reason_code: z.enum(HANDOFF_REASONS), summary: z.string().min(3).max(600), public_watch_id: id.nullable(),
  }).strict(),
  send_customer_message: z.object({ template_id: z.enum(AI_TEMPLATES) }).strict(),
} as const;

export type ToolName = keyof typeof schemas;
export const TOOL_NAMES = Object.keys(schemas) as ToolName[];

const s = (description: string) => ({ type: ['string', 'null'], description });

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: 'list_public_watches',
    description: 'List watches approved for public sale. Returns public ids, titles, collection, reference and decoded specifications. Use null for filters you do not need.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false,
      required: ['collection', 'material', 'movement', 'available_only'],
      properties: {
        collection: s('Collection name, e.g. "Long Island", or null'),
        material: s('Material code value, e.g. rose_gold_18k, white_gold_18k, stainless_steel, titanium, or null'),
        movement: s('quartz | automatic | manual_winding, or null'),
        available_only: { type: ['boolean', 'null'], description: 'Default true' },
      },
    },
  },
  {
    name: 'get_public_watch_details',
    description: 'Approved public details of one watch (description, specifications, verification tier, availability).',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['public_watch_id'],
      properties: { public_watch_id: { type: 'string', description: 'Public id such as gw1a2b3c4d5e' } } },
  },
  {
    name: 'get_approved_offer',
    description: 'The current approved customer-facing offer for a watch (Daily Drop price, evidenced reference retail price, terms). This is the only price you may quote.',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['public_watch_id'],
      properties: { public_watch_id: { type: 'string' } } },
  },
  {
    name: 'get_todays_drop',
    description: "Today's Daily Drop: watch id, opening time (20:00 Gulf time), live state and approved price.",
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: [], properties: {} },
  },
  {
    name: 'join_daily_drop',
    description: 'Register the verified customer in this conversation for a scheduled Drop (must be before it opens).',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['drop_id'], properties: { drop_id: { type: 'string' } } },
  },
  {
    name: 'get_my_reservation_status',
    description: "Status of the verified customer's OWN reservations/orders in this conversation. Pass null to list their recent reservations.",
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['reservation_id'],
      properties: { reservation_id: { type: ['string', 'null'] } } },
  },
  {
    name: 'create_customer_inquiry',
    description: 'Record an inquiry for a representative. The summary must not contain contact, payment or address details.',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['public_watch_id', 'summary'],
      properties: { public_watch_id: { type: ['string', 'null'] }, summary: { type: 'string' } } },
  },
  {
    name: 'request_human_handoff',
    description: 'Escalate to a human representative. Required for payment/closing, discounts, authenticity or condition doubts, complaints/returns, privacy requests, unusual shipping, fraud signals, identity problems, explicit requests for a human, or anything outside your permissions.',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['reason_code', 'summary', 'public_watch_id'],
      properties: {
        reason_code: { type: 'string', enum: [...HANDOFF_REASONS] },
        summary: { type: 'string', description: 'Short neutral summary without personal data' },
        public_watch_id: { type: ['string', 'null'] },
      } },
  },
  {
    name: 'send_customer_message',
    description: 'Send an approved WhatsApp template to the customer in this conversation. secure_form_link sends the private form for delivery/payment details.',
    strict: true,
    input_schema: { type: 'object', additionalProperties: false, required: ['template_id'],
      properties: { template_id: { type: 'string', enum: [...AI_TEMPLATES] } } },
  },
];

export interface ToolContext {
  db: Db;
  /** sha256 of the conversation session token, or null for an unverified sender */
  sessionHash: Buffer | null;
}

export interface ToolOutcome { ok: boolean; content: string; denied?: boolean }

const NO_SESSION = Buffer.alloc(32); // never matches a real session

async function deny(ctx: ToolContext, tool: string, reason: string): Promise<ToolOutcome> {
  await ctx.db.as('gw_ai', (q) => q.query('select ai_gateway.deny($1, $2, $3)', [ctx.sessionHash ?? NO_SESSION, tool, reason]));
  return { ok: false, denied: true, content: JSON.stringify({ error: 'not_permitted', detail: reason }) };
}

const pick = <T extends object>(rows: T[], max = 12) => rows.slice(0, max);

export async function dispatchTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  if (!(TOOL_NAMES as string[]).includes(name)) return deny(ctx, name, 'unknown_tool');
  const parsed = schemas[name as ToolName].safeParse(rawInput);
  if (!parsed.success) return deny(ctx, name, 'invalid_arguments');
  const a = parsed.data as Record<string, unknown>;
  const sess = ctx.sessionHash ?? NO_SESSION;

  const run = <T extends object>(sql: string, params: unknown[]) => ctx.db.as('gw_ai', (q) => q.query<T>(sql, params));
  const json = (v: unknown) => ({ ok: true, content: neutraliseToolText(JSON.stringify(v), 6000) });

  switch (name as ToolName) {
    case 'list_public_watches': {
      const rows = await run('select * from ai_gateway.list_public_watches($1)', [JSON.stringify({
        collection: a.collection, material: a.material, movement: a.movement, available_only: a.available_only ?? true, limit: 8,
      })]);
      return json({ watches: pick(rows) });
    }
    case 'get_public_watch_details': {
      const rows = await run('select * from ai_gateway.get_public_watch_details($1)', [a.public_watch_id]);
      return json(rows[0] ?? { error: 'not_found' });
    }
    case 'get_approved_offer': {
      const rows = await run('select * from ai_gateway.get_approved_offer($1)', [a.public_watch_id]);
      return json(rows[0] ?? { offer: null, note: 'No approved offer. Do not quote any price; offer a private quotation via a representative.' });
    }
    case 'get_todays_drop': {
      const rows = await run('select drop_id, drop_date, public_watch_id, opens_at, closes_at, state, offer_price, currency, reference_price_aed, reference_evidence_label from api_public.today_drop()', []);
      return json(rows[0] ?? { drop: null, note: 'No Drop is scheduled. Never invent one.' });
    }
    case 'join_daily_drop': {
      if (!ctx.sessionHash) return deny(ctx, name, 'no_verified_session');
      const rows = await run<{ r: string }>('select ai_gateway.join_daily_drop($1, $2) as r', [sess, a.drop_id]);
      return json({ result: rows[0]?.r });
    }
    case 'get_my_reservation_status': {
      if (!ctx.sessionHash) return deny(ctx, name, 'no_verified_session');
      const rows = await run('select * from ai_gateway.get_my_reservation_status($1, $2)', [sess, a.reservation_id]);
      return json({ reservations: rows });
    }
    case 'create_customer_inquiry': {
      if (!ctx.sessionHash) return deny(ctx, name, 'no_verified_session');
      const rows = await run<{ id: string | null }>('select ai_gateway.create_customer_inquiry($1, $2, $3) as id',
        [sess, a.public_watch_id, redact(String(a.summary)).text]);
      return json({ recorded: Boolean(rows[0]?.id) });
    }
    case 'request_human_handoff': {
      if (!ctx.sessionHash) return deny(ctx, name, 'no_verified_session');
      const rows = await run<{ id: string | null }>('select ai_gateway.request_human_handoff($1, $2, $3, $4) as id',
        [sess, a.reason_code, redact(String(a.summary)).text, a.public_watch_id]);
      return json({ handed_off: Boolean(rows[0]?.id) });
    }
    case 'send_customer_message': {
      if (!ctx.sessionHash) return deny(ctx, name, 'no_verified_session');
      const rows = await run<{ r: string }>('select ai_gateway.send_customer_message($1, $2) as r', [sess, a.template_id]);
      return json({ result: rows[0]?.r });
    }
  }
}
