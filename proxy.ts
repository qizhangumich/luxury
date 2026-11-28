import { NextResponse, type NextRequest } from 'next/server';
import { PREVIEW_COOKIE, previewToken, sameSecret } from '@/lib/preview-gate';

/**
 * Private-preview gate. When PREVIEW_PASSWORD is set (hosted preview only), every request needs
 * either the preview cookie set by `/preview-login` or HTTP Basic credentials with that password
 * (any user name; kept for scripts). Page visits without either are sent to the password page;
 * everything else (photos, data requests) gets 401. Without PREVIEW_PASSWORD (local dev,
 * production) this is a no-op.
 */
function passwordFrom(header: string | null): string | null {
  if (!header?.startsWith('Basic ')) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const i = decoded.indexOf(':');
    return i === -1 ? null : decoded.slice(i + 1);
  } catch {
    return null;
  }
}

const GATE_HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };

export async function proxy(req: NextRequest) {
  const expected = process.env.PREVIEW_PASSWORD;
  if (!expected) return NextResponse.next();
  const { pathname, search } = req.nextUrl;
  if (pathname === '/preview-login') return NextResponse.next();

  const cookie = req.cookies.get(PREVIEW_COOKIE)?.value;
  if (cookie && (await sameSecret(cookie, await previewToken(expected)))) return NextResponse.next();
  const given = passwordFrom(req.headers.get('authorization'));
  if (given !== null && (await sameSecret(given, expected))) return NextResponse.next();

  const isPageVisit = req.method === 'GET' && (req.headers.get('accept') ?? '').includes('text/html');
  if (isPageVisit) {
    const login = new URL('/preview-login', req.url);
    if (pathname !== '/') login.searchParams.set('next', pathname + search);
    const res = NextResponse.redirect(login, 303);
    for (const [k, v] of Object.entries(GATE_HEADERS)) res.headers.set(k, v);
    return res;
  }
  return new NextResponse('Private preview: authentication required.', { status: 401, headers: GATE_HEADERS });
}

export const config = {
  // everything except Next's own static assets
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
