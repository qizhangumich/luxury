import 'server-only';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { env } from './env';

/**
 * Role-scoped database access (spec §5: distinct service identities).
 *
 * Every call names the service role it acts as. Production connects with a
 * separate LOGIN role per service (env DATABASE_URL_<ROLE>), each a member of
 * exactly one gw_* group role, so a compromised service can only do what its
 * role is granted. Locally (PGlite) the same SQL runs and each transaction
 * does `SET LOCAL ROLE <role>`, so grants, RLS and definer functions are
 * enforced identically in dev and in the test-suite.
 */
export type ServiceRole =
  | 'gw_web' | 'gw_customer' | 'gw_ai' | 'gw_messaging' | 'gw_admin_auth' | 'gw_crm'
  | 'gw_inventory' | 'gw_pricing' | 'gw_privacy' | 'gw_seo' | 'gw_import' | 'gw_auditor';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db {
  as<T>(role: ServiceRole, fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Owner-level access for migrations / local seeding only. Never used by request handlers. */
  owner<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
}

const ROLES: ReadonlySet<string> = new Set([
  'gw_web', 'gw_customer', 'gw_ai', 'gw_messaging', 'gw_admin_auth', 'gw_crm', 'gw_inventory',
  'gw_pricing', 'gw_privacy', 'gw_seo', 'gw_import', 'gw_auditor',
]);

export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

export async function applyMigrations(exec: (sql: string) => Promise<unknown>, q: Queryable) {
  await exec('create table if not exists public.gwv_migrations (name text primary key, applied_at timestamptz default now())');
  const done = new Set((await q.query<{ name: string }>('select name from public.gwv_migrations')).map((r) => r.name));
  for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
    await q.query('insert into public.gwv_migrations (name) values ($1)', [f]);
  }
}

// ------------------------------------------------------------------ PGlite (local / tests)
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  const ownerQ: Queryable = { query: async (sql, params) => (await pg.query(sql, params as unknown[])).rows as never };
  await applyMigrations((sql) => pg.exec(sql), ownerQ);

  return {
    async as(role, fn) {
      if (!ROLES.has(role)) throw new Error('unknown role');
      return pg.transaction(async (tx) => {
        await tx.query(`set local role ${role}`); // role name is from a closed allow-list
        return fn({ query: async (sql, params) => (await tx.query(sql, params as unknown[])).rows as never });
      });
    },
    async owner(fn) {
      return pg.transaction(async (tx) =>
        fn({ query: async (sql, params) => (await tx.query(sql, params as unknown[])).rows as never }),
      );
    },
  };
}

// ------------------------------------------------------------------ Postgres (Supabase etc.)
async function createPostgresDb(): Promise<Db> {
  const postgres = (await import('postgres')).default;
  const clients = new Map<string, ReturnType<typeof postgres>>();
  const client = (role: string) => {
    let c = clients.get(role);
    if (!c) {
      const url = process.env[`DATABASE_URL_${role.toUpperCase()}`];
      if (!url) throw new Error(`missing connection for ${role}`); // fail closed, never fall back to a privileged URL
      c = postgres(url, { max: 5, prepare: false, ssl: 'require' });
      clients.set(role, c);
    }
    return c;
  };
  const wrap = (sql: ReturnType<typeof postgres>): Queryable => ({
    query: async (text, params) => (await sql.unsafe(text, (params ?? []) as never[])) as never,
  });
  return {
    async as(role, fn) {
      if (!ROLES.has(role)) throw new Error('unknown role');
      return client(role).begin((tx) => fn(wrap(tx as never))) as Promise<never>;
    },
    async owner() {
      throw new Error('owner access is disabled outside local development; run migrations with the Supabase CLI');
    },
  };
}

const g = globalThis as unknown as { __gwvDb?: Promise<Db> };

export function db(): Promise<Db> {
  if (!g.__gwvDb) {
    g.__gwvDb = env.dbDriver === 'postgres' ? createPostgresDb() : createPgliteDb(env.pgliteDir);
  }
  return g.__gwvDb;
}

/** Map Postgres error codes raised by the API functions to safe client messages. */
export function publicError(e: unknown): { code: string; status: number } {
  const c = (e as { code?: string })?.code;
  switch (c) {
    case '28000': return { code: 'not_authenticated', status: 401 };
    case '28P01': return { code: 'reauth_required', status: 401 };
    case '42501': return { code: 'forbidden', status: 403 };
    case '53400': return { code: 'rate_limited', status: 429 };
    case 'P0002': return { code: 'not_found', status: 404 };
    case '22023': return { code: 'invalid_request', status: 400 };
    case '23505': return { code: 'conflict', status: 409 };
    default: return { code: 'server_error', status: 500 };
  }
}

/** Message of a Postgres-raised exception is safe to show to authenticated staff (it is authored in our SQL). */
export function staffErrorMessage(e: unknown): string {
  const code = (e as { code?: string })?.code;
  const msg = (e as { message?: string })?.message ?? 'error';
  return code && /^(22023|42501|28000|28P01|P0002|23505|53400)$/.test(code) ? msg : 'Unexpected error';
}
