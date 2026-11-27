import type { NextConfig } from 'next';

const isProd = process.env.GWV_ENV === 'production';
const isHosted = isProd || process.env.GWV_ENV === 'preview';

// Strict CSP: no third-party scripts, analytics or fonts at runtime (fonts are self-hosted by next/font).
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isHosted ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const config: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ['@electric-sql/pglite'],
  async redirects() {
    const paths = ['daily-drop', 'watches', 'my-reservations', 'how-it-works', 'privacy'];
    return [
      { source: '/', has: [{ type: 'header', key: 'accept-language', value: '(?:^|.*,)\\s*ar.*' }], destination: '/ar', permanent: false },
      { source: '/', destination: '/en', permanent: false },
      ...paths.map((p) => ({ source: `/${p}/:rest*`, destination: `/en/${p}/:rest*`, permanent: false })),
      ...paths.map((p) => ({ source: `/${p}`, destination: `/en/${p}`, permanent: false })),
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
          ...(isHosted ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : []),
        ],
      },
      { source: '/admin/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
      { source: '/:locale/my-reservations', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};

export default config;
