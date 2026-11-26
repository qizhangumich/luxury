import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveMedia } from '@/lib/server/catalog';
import { env } from '@/lib/server/env';

/**
 * Serves ONLY approved derivatives of PUBLISHED watches (spec §3, §12): the key
 * is an opaque media id, resolution happens in the database (published + image
 * QA approved), and the file must live inside the restricted media root. The
 * source PDF and original extracted images are never reachable from here.
 * In production these derivatives are copied to a public object-storage bucket
 * at publication time; this route is the local/dev equivalent.
 */
const VARIANTS = new Set(['tile', 'thumb', 'square']);

export async function GET(_req: Request, ctx: { params: Promise<{ key: string; variant: string }> }) {
  const { key, variant } = await ctx.params;
  if (!VARIANTS.has(variant)) return new Response('Not found', { status: 404 });
  const dir = await resolveMedia(key);
  if (!dir || !/^derivatives\/\d{3}$/.test(dir)) return new Response('Not found', { status: 404 });
  const root = path.resolve(env.mediaRoot);
  const file = path.resolve(/*turbopackIgnore: true*/ root, dir, `${variant}.webp`);
  if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const buf = await readFile(/*turbopackIgnore: true*/ file); // runtime-only path inside the restricted media root
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
