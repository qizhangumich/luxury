import { NextResponse, type NextRequest } from 'next/server';
import { PREVIEW_COOKIE, PREVIEW_COOKIE_MAX_AGE, previewToken, safeNext, sameSecret } from '@/lib/preview-gate';

/**
 * Password page for the private preview (works in every browser, including in-app browsers that
 * never show an HTTP Basic prompt). Exists only while PREVIEW_PASSWORD is set.
 */
export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(next: string, failed: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Gulf Watch Vault · Private preview</title>
<style>
  :root { color-scheme: dark; --bg:#0b0a08; --panel:#15130f; --line:#3a3224; --gold:#c9a86a; --text:#efe9dd; --muted:#a39a88; --err:#e0846f; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--text);
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Arabic", sans-serif; padding:16px; }
  main { width:100%; max-width:380px; background:var(--panel); border:1px solid var(--line); padding:32px 28px; text-align:center; }
  .mark { letter-spacing:.32em; font-size:12px; color:var(--gold); text-transform:uppercase; }
  h1 { font-weight:400; font-size:24px; margin:10px 0 4px; letter-spacing:.02em; }
  .ar { direction:rtl; font-size:15px; color:var(--muted); margin:0 0 24px; }
  label { display:block; text-align:start; font-size:13px; color:var(--muted); margin-bottom:6px; }
  input[type=password] { width:100%; padding:12px 14px; background:#0f0e0b; border:1px solid var(--line); color:var(--text);
         font-size:16px; outline:none; }
  input[type=password]:focus { border-color:var(--gold); }
  button { width:100%; margin-top:16px; padding:12px; background:var(--gold); color:#14110b; border:0; font-size:15px;
           letter-spacing:.08em; text-transform:uppercase; cursor:pointer; }
  button:hover { filter:brightness(1.08); }
  .err { color:var(--err); font-size:14px; margin:0 0 14px; }
  .ar-line { display:block; margin-top:2px; }
  .note { margin-top:22px; font-size:12px; color:var(--muted); }
</style>
</head>
<body>
<main>
  <div class="mark">Gulf Watch Vault</div>
  <h1>Private preview</h1>
  <p class="ar" lang="ar">معاينة خاصة</p>
  ${failed ? '<p class="err" role="alert">That password is not right. Please try again.<span class="ar-line" lang="ar" dir="rtl">كلمة المرور غير صحيحة، حاول مرة أخرى.</span></p>' : ''}
  <form method="post" action="/preview-login">
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="pw">Password · <span lang="ar">كلمة المرور</span></label>
    <input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Enter · دخول</button>
  </form>
  <p class="note">Demonstration site. No sales, no real customer data.</p>
</main>
</body>
</html>`;
}

export async function GET(req: NextRequest) {
  if (!process.env.PREVIEW_PASSWORD) return new NextResponse('Not found', { status: 404 });
  const next = safeNext(req.nextUrl.searchParams.get('next'));
  const failed = req.nextUrl.searchParams.get('e') === '1';
  return new NextResponse(page(next, failed), {
    status: failed ? 401 : 200,
    headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

export async function POST(req: NextRequest) {
  const expected = process.env.PREVIEW_PASSWORD;
  if (!expected) return new NextResponse('Not found', { status: 404 });
  let given = '';
  let next = '/';
  try {
    const form = await req.formData();
    given = String(form.get('password') ?? '');
    next = safeNext(String(form.get('next') ?? ''));
  } catch {
    /* malformed body counts as a wrong password */
  }
  if (given && (await sameSecret(given, expected))) {
    const res = NextResponse.redirect(new URL(next, req.url), 303);
    res.cookies.set(PREVIEW_COOKIE, await previewToken(expected), {
      httpOnly: true,
      secure: req.nextUrl.protocol === 'https:',
      sameSite: 'lax',
      path: '/',
      maxAge: PREVIEW_COOKIE_MAX_AGE,
    });
    for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v);
    return res;
  }
  await new Promise((r) => setTimeout(r, 600)); // slows guessing; the password itself is 96 random bits
  const back = new URL('/preview-login', req.url);
  back.searchParams.set('e', '1');
  if (next !== '/') back.searchParams.set('next', next);
  const res = NextResponse.redirect(back, 303);
  for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v);
  return res;
}
