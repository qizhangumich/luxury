import { redact } from './redact';

/**
 * Minimal structured logger with mandatory redaction (spec §8.6). Never log
 * request bodies, database rows, tokens, phone numbers or message text; pass
 * opaque IDs and codes only. Values are still scrubbed defensively.
 */
type Fields = Record<string, string | number | boolean | null | undefined>;

const SECRETISH = /token|secret|password|authorization|cookie|phone|name|address|body|message|text|code/i;

function scrub(fields: Fields = {}): Fields {
  const out: Fields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRETISH.test(k)) { out[k] = '[omitted]'; continue; }
    out[k] = typeof v === 'string' ? redact(v).text.slice(0, 200) : v;
  }
  return out;
}

function emit(level: 'info' | 'warn' | 'error', event: string, fields?: Fields) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...scrub(fields) });
  if (level === 'error') console.error(line); else if (level === 'warn') console.warn(line); else console.log(line);
}

export const log = {
  info: (event: string, fields?: Fields) => emit('info', event, fields),
  warn: (event: string, fields?: Fields) => emit('warn', event, fields),
  /** Errors: only the error *code/class*, never the message (it may echo input). */
  error: (event: string, err: unknown, fields?: Fields) =>
    emit('error', event, { ...fields, err: (err as { code?: string })?.code ?? (err as Error)?.name ?? 'unknown' }),
};
