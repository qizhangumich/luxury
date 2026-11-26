import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { adminCall } from '@/lib/server/admin';
import { env } from '@/lib/server/env';

/**
 * Restricted image access for visual QA (inventory/finance roles, MFA session).
 * 'source' returns the original bytes extracted from FM+336.pdf so reviewers can
 * confirm the derivative did not alter the watch. Never cached, never public.
 */
const VARIANTS = new Set(['tile', 'thumb', 'square', 'source']);
const TYPES: Record<string, string> = { '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

export async function GET(_req: Request, ctx: { params: Promise<{ item: string; variant: string }> }) {
  const { item, variant } = await ctx.params;
  if (!VARIANTS.has(variant) || !/^[0-9a-f-]{36}$/.test(item)) return new Response('Not found', { status: 404 });
  let dir: string | null = null;
  try {
    const [d] = await adminCall<{ image_derivative_dir: string | null }>('gw_inventory', 'select image_derivative_dir from api_inventory.draft_detail($1, $2)', [item]);
    dir = d?.image_derivative_dir ?? null;
  } catch {
    return new Response('Forbidden', { status: 403 });
  }
  const m = dir?.match(/^derivatives\/(\d{3})$/);
  if (!m) return new Response('Not found', { status: 404 });
  const root = path.resolve(env.mediaRoot);
  let file: string;
  if (variant === 'source') {
    const name = (await readdir(/*turbopackIgnore: true*/ path.join(root, 'source')).catch(() => [] as string[])).find((n) => n.startsWith(`${m[1]}.`));
    if (!name) return new Response('Not found', { status: 404 });
    file = path.resolve(/*turbopackIgnore: true*/ root, 'source', name);
  } else {
    file = path.resolve(/*turbopackIgnore: true*/ root, dir!, `${variant}.webp`);
  }
  if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const buf = await readFile(/*turbopackIgnore: true*/ file); // runtime-only path inside the restricted media root
    return new Response(new Uint8Array(buf), {
      headers: { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store, private' },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
