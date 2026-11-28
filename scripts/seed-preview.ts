/**
 * Hosted PRIVATE PREVIEW setup on Supabase (demo data and synthetic customers only).
 * Run from the operator's machine; never from a deployment.
 *
 *   npx tsx --conditions=react-server scripts/seed-preview.ts [--demo 12]
 *
 * Reads `.env.preview.local` (gitignored, written by the operator):
 *   DATABASE_URL_OWNER          Supabase "Session pooler" connection string (postgres user)
 *   SUPABASE_URL                https://<ref>.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY   used ONLY by this script to upload photos; never deployed
 *
 * Generates once and reuses `.data/preview-secrets.json` (gitignored): field-encryption keys,
 * the preview password and one password per service login role.
 *
 * 1. Applies the migrations as the owner, locks the migrations table away from the Supabase API.
 * 2. Creates one LOGIN role per service (member of exactly one gw_* group).
 * 3. Seeds through the same code as the local seed: inventory WITHOUT serial numbers,
 *    preview staff (credentials -> .data/preview-credentials.json), synthetic customers,
 *    N demo watches through the real publication gates, Drops.
 * 4. Uploads the approved derivatives of the published watches to a public bucket,
 *    keyed by their opaque media id.
 * 5. Writes the deployment environment to `.data/preview-env.json` (for `vercel env`).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SECRETS = path.resolve('.data/preview-secrets.json');
const ENV_OUT = path.resolve('.data/preview-env.json');
const BUCKET = 'gwv-media';
const ROLES = ['gw_web', 'gw_customer', 'gw_ai', 'gw_messaging', 'gw_admin_auth', 'gw_crm', 'gw_inventory',
  'gw_pricing', 'gw_privacy', 'gw_seo', 'gw_auditor', 'gw_import'] as const;
const DEPLOYED_ROLES = ROLES.filter((r) => r !== 'gw_import'); // import runs only from this script

const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : dflt;
};

function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) throw new Error(`${file} not found: create it with DATABASE_URL_OWNER, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY`);
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const b64 = () => randomBytes(32).toString('base64');
const pw = () => randomBytes(24).toString('base64url');

/** Supabase pooler user names are <role>.<project-ref>; the transaction pooler (6543) suits serverless. */
function serviceUrl(owner: URL, role: string, password: string): string {
  const user = decodeURIComponent(owner.username);
  const ref = user.includes('.') ? user.split('.').slice(1).join('.') : owner.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1];
  if (!ref) throw new Error('DATABASE_URL_OWNER must be the Supabase "Session pooler" string (user postgres.<ref>)');
  const u = new URL(owner.toString());
  u.username = encodeURIComponent(`gwv_${role.slice(3)}_login.${ref}`);
  u.password = encodeURIComponent(password);
  if (u.hostname.endsWith('pooler.supabase.com')) u.port = '6543';
  u.search = '';
  return u.toString();
}

async function main() {
  const local = readEnvFile(path.resolve('.env.preview.local'));
  for (const k of ['DATABASE_URL_OWNER', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!local[k]) throw new Error(`${k} missing in .env.preview.local`);
  }
  mkdirSync(path.dirname(SECRETS), { recursive: true });
  const secrets: Record<string, string> = existsSync(SECRETS) ? JSON.parse(readFileSync(SECRETS, 'utf8')) : {};
  secrets.PII_ENC_KEY ??= b64();
  secrets.PII_LOOKUP_KEY ??= b64();
  secrets.OTP_HMAC_KEY ??= b64();
  secrets.PREVIEW_PASSWORD ??= randomBytes(12).toString('base64url');
  for (const r of ROLES) secrets[`ROLE_PW_${r}`] ??= pw();
  writeFileSync(SECRETS, JSON.stringify(secrets, null, 2), { mode: 0o600 });

  // the seed must encrypt with exactly the keys the deployment will use
  process.env.GWV_ENV = 'preview';
  process.env.PII_ENC_KEY = secrets.PII_ENC_KEY;
  process.env.PII_LOOKUP_KEY = secrets.PII_LOOKUP_KEY;
  process.env.OTP_HMAC_KEY = secrets.OTP_HMAC_KEY;
  const { applyMigrations } = await import('../lib/server/db');
  const { env } = await import('../lib/server/env');
  const { seedAll } = await import('./seed-core');
  const postgres = (await import('postgres')).default;

  const ownerUrl = new URL(local.DATABASE_URL_OWNER);
  const sql = postgres(local.DATABASE_URL_OWNER, { max: 1, prepare: false, ssl: 'require', onnotice: () => {} });
  type Q = { query<T = Record<string, unknown>>(s: string, p?: unknown[]): Promise<T[]> };
  const wrap = (tx: { unsafe: (s: string, p?: never[]) => Promise<unknown> }): Q =>
    ({ query: async (s, p) => (await tx.unsafe(s, (p ?? []) as never[])) as never });

  try {
    // 1. migrations
    await applyMigrations((s) => sql.unsafe(s), wrap(sql as never));
    await sql.unsafe(`alter table public.gwv_migrations enable row level security;
      revoke all on public.gwv_migrations from anon, authenticated;`);
    console.log('migrations applied');

    // 2. one login role per service; the owner may SET ROLE to the groups for seeding
    for (const r of ROLES) {
      const login = `gwv_${r.slice(3)}_login`;
      const exists = await sql`select 1 from pg_roles where rolname = ${login}`;
      const pass = secrets[`ROLE_PW_${r}`].replace(/'/g, "''");
      await sql.unsafe(exists.length
        ? `alter role ${login} with login password '${pass}'`
        : `create role ${login} login password '${pass}'`);
      await sql.unsafe(`grant ${r} to ${login}`);
      await sql.unsafe(`grant ${r} to current_user`);
    }
    console.log(`service login roles: ${ROLES.length}`);

    // 3. seed through the shared code (owner session + SET LOCAL ROLE, like PGlite)
    const d = {
      as: <T>(role: string, fn: (q: Q) => Promise<T>) =>
        sql.begin(async (tx) => { await tx.unsafe(`set local role ${role}`); return fn(wrap(tx as never)); }) as Promise<T>,
      owner: <T>(fn: (q: Q) => Promise<T>) => sql.begin((tx) => fn(wrap(tx as never))) as Promise<T>,
    };
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from public_catalog.watches_public`;
    if (n > 0) {
      console.log(`already seeded (${n} published watches); skipping seed`);
    } else {
      await seedAll(d as never, {
        inventoryPath: path.resolve(arg('inventory', '../gwv-restricted/inventory/inventory_restricted.json')!),
        demoCount: Number(arg('demo', '12')),
        credPath: path.resolve('.data/preview-credentials.json'),
        credNote: 'PRIVATE PREVIEW back-office test accounts (synthetic data only). TOTP secrets are in this file.',
        staff: [
          ['owner@preview.gwv', 'Preview Owner', ['owner']],
          ['sales@preview.gwv', 'Preview Sales Rep', ['sales_rep']],
        ],
        withSerials: false,
        demoLabel: 'PREVIEW DEMO',
      });
    }

    // 4. photos of published watches -> public bucket <key>/<variant>.webp
    const base = local.SUPABASE_URL.replace(/\/+$/, '');
    // legacy service_role JWTs go in both headers; new sb_secret_ keys only in `apikey` (the gateway mints the JWT)
    const key = local.SUPABASE_SERVICE_ROLE_KEY;
    const auth: Record<string, string> = key.startsWith('sb_secret_') ? { apikey: key } : { Authorization: `Bearer ${key}`, apikey: key };
    const mk = await fetch(`${base}/storage/v1/bucket`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true, allowed_mime_types: ['image/webp'], file_size_limit: 5_000_000 }),
    });
    if (!mk.ok && mk.status !== 409 && !(await mk.text()).includes('already exists')) throw new Error(`bucket create failed: ${mk.status}`);
    const published = await sql<{ image_key: string }[]>`select image_key from public_catalog.watches_public`;
    let up = 0;
    for (const { image_key } of published) {
      // same gate as the live site: only a published, image-approved watch resolves
      const [{ dir }] = await d.as('gw_web', (q) => q.query<{ dir: string | null }>('select api_public.resolve_media($1) as dir', [image_key]));
      if (!dir || !/^derivatives\/\d{3}$/.test(dir)) continue;
      for (const variant of ['tile', 'thumb', 'square']) {
        const file = path.join(env.mediaRoot, dir, `${variant}.webp`);
        const r = await fetch(`${base}/storage/v1/object/${BUCKET}/${image_key}/${variant}.webp`, {
          method: 'POST', headers: { ...auth, 'Content-Type': 'image/webp', 'x-upsert': 'true', 'Cache-Control': '3600' },
          body: readFileSync(file),
        });
        if (!r.ok) throw new Error(`upload failed for ${image_key}/${variant}: ${r.status}`);
        up++;
      }
    }
    console.log(`photos uploaded: ${up} files for ${published.length} published watches`);

    // 5. deployment environment (values never printed)
    const out: Record<string, string> = {
      GWV_ENV: 'preview',
      GWV_DB_DRIVER: 'postgres',
      GWV_MEDIA_BASE_URL: `${base}/storage/v1/object/public/${BUCKET}`,
      PII_ENC_KEY: secrets.PII_ENC_KEY,
      PII_LOOKUP_KEY: secrets.PII_LOOKUP_KEY,
      OTP_HMAC_KEY: secrets.OTP_HMAC_KEY,
      PREVIEW_PASSWORD: secrets.PREVIEW_PASSWORD,
    };
    for (const r of DEPLOYED_ROLES) out[`DATABASE_URL_${r.toUpperCase()}`] = serviceUrl(ownerUrl, r, secrets[`ROLE_PW_${r}`]);
    writeFileSync(ENV_OUT, JSON.stringify(out, null, 2), { mode: 0o600 });
    console.log(`deployment env (${Object.keys(out).length} variables) -> ${ENV_OUT}`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
