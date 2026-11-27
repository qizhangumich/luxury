import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveMedia } from '@/lib/server/catalog';
import { env } from '@/lib/server/env';

/**
 * Serves ONLY approved derivatives of PUBLISHED watches (spec §3, §12): the key
 * is an opaque media id, resolution happens in the database (published + image
 * QA approved), and the file must live inside the restricted media root. The
 * source PDF and original extracted images are never reachable from here.
 * Hosted (GWV_MEDIA_BASE_URL set): approved derivatives of published watches are
 * copied to a public bucket as <key>/<variant>.webp and streamed from there.
 * Locally they are read from the restricted media root.
 */
const VARIANTS = new Set(['tile', 'thumb', 'square']);
const IMAGE_HEADERS = {
  'Content-Type': 'image/webp',
  'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
  'X-Content-Type-Options': 'nosniff',
};

export async function GET(_req: Request, ctx: { params: Promise<{ key: string; variant: string }> }) {
  const { key, variant } = await ctx.params;
  if (!VARIANTS.has(variant)) return new Response('Not found', { status: 404 });
  const dir = await resolveMedia(key);
  if (!dir || !/^derivatives\/\d{3}$/.test(dir)) return new Response('Not found', { status: 404 });
  if (env.mediaBaseUrl) {
    // Hosted: the public bucket holds only approved derivatives of published watches, keyed
    // by the same opaque id. The database check above still gates every request.
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return new Response('Not found', { status: 404 });
    const upstream = await fetch(`${env.mediaBaseUrl}/${key}/${variant}.webp`, { cache: 'no-store' }).catch(() => null);
    if (!upstream?.ok || !upstream.body) return new Response('Not found', { status: 404 });
    return new Response(upstream.body, { headers: IMAGE_HEADERS });
  }
  const root = path.resolve(env.mediaRoot);
  const file = path.resolve(/*turbopackIgnore: true*/ root, dir, `${variant}.webp`);
  if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const buf = await readFile(/*turbopackIgnore: true*/ file); // runtime-only path inside the restricted media root
    return new Response(new Uint8Array(buf), { headers: IMAGE_HEADERS });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
