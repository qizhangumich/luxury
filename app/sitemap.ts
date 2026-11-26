import type { MetadataRoute } from 'next';
import { listWatches } from '@/lib/server/catalog';
import { env } from '@/lib/server/env';

export const dynamic = 'force-dynamic';

/** Published catalog only, with hreflang alternates for English and Arabic (spec §11). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = env.siteUrl;
  const page = (p: string, priority: number): MetadataRoute.Sitemap[number] => ({
    url: `${base}/en${p}`, changeFrequency: 'daily', priority,
    alternates: { languages: { en: `${base}/en${p}`, ar: `${base}/ar${p}` } },
  });
  const watches = await listWatches().catch(() => []);
  return [
    page('', 1), page('/daily-drop', 0.9), page('/watches', 0.8), page('/how-it-works', 0.5), page('/privacy', 0.2),
    ...watches.map((w) => ({ ...page(`/watches/${w.slug}`, 0.7), lastModified: new Date(w.updated_at) })),
  ];
}
