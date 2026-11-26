import type { MetadataRoute } from 'next';
import { env } from '@/lib/server/env';

export default function robots(): MetadataRoute.Robots {
  if (!env.isProduction) return { rules: [{ userAgent: '*', disallow: '/' }] };
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/admin', '/api', '/dev', '/en/my-reservations', '/ar/my-reservations'] }],
    sitemap: `${env.siteUrl}/sitemap.xml`,
  };
}
