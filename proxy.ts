import { NextResponse, type NextRequest } from 'next/server';

/**
 * Private-preview gate. When PREVIEW_PASSWORD is set (hosted preview only), every
 * request needs HTTP Basic credentials with that password (any user name). The
 * comparison runs on SHA-256 digests so its timing does not depend on how much of
 * the password matched. Without PREVIEW_PASSWORD (local dev, production) this is a no-op.
 */
const enc = new TextEncoder();

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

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

export async function proxy(req: NextRequest) {
  const expected = process.env.PREVIEW_PASSWORD;
  if (!expected) return NextResponse.next();
  const given = passwordFrom(req.headers.get('authorization'));
  if (given !== null && (await sameSecret(given, expected))) return NextResponse.next();
  return new NextResponse('Private preview: authentication required.', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="Gulf Watch Vault preview", charset="UTF-8"',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export const config = {
  // everything except Next's own static assets
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
