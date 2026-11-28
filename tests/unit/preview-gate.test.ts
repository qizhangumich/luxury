import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { GET, POST } from '@/app/preview-login/route';
import { PREVIEW_COOKIE, previewToken, safeNext } from '@/lib/preview-gate';

const PW = 'test-preview-password';
const base = 'https://preview.example.test';
const req = (path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {}) =>
  new NextRequest(new URL(path, base), init);

beforeEach(() => { process.env.PREVIEW_PASSWORD = PW; });
afterEach(() => { delete process.env.PREVIEW_PASSWORD; });

describe('preview gate (proxy)', () => {
  it('is a no-op without PREVIEW_PASSWORD', async () => {
    delete process.env.PREVIEW_PASSWORD;
    const r = await proxy(req('/en', { headers: { accept: 'text/html' } }));
    expect(r.headers.get('x-middleware-next')).toBe('1');
  });

  it('sends page visits to the password page, keeping the destination', async () => {
    const r = await proxy(req('/en/watches?x=1', { headers: { accept: 'text/html,application/xhtml+xml' } }));
    expect(r.status).toBe(303);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.pathname).toBe('/preview-login');
    expect(loc.searchParams.get('next')).toBe('/en/watches?x=1');
  });

  it('refuses photos and data requests with 401 and no browser prompt', async () => {
    const r = await proxy(req('/api/media/abcdefgh12/tile', { headers: { accept: 'image/webp' } }));
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toBeNull();
  });

  it('lets the password page itself through', async () => {
    const r = await proxy(req('/preview-login', { headers: { accept: 'text/html' } }));
    expect(r.headers.get('x-middleware-next')).toBe('1');
  });

  it('accepts the right cookie and rejects a forged one', async () => {
    const good = await proxy(req('/en', { headers: { accept: 'text/html', cookie: `${PREVIEW_COOKIE}=${await previewToken(PW)}` } }));
    expect(good.headers.get('x-middleware-next')).toBe('1');
    const bad = await proxy(req('/en', { headers: { accept: 'text/html', cookie: `${PREVIEW_COOKIE}=${await previewToken('guess')}` } }));
    expect(bad.status).toBe(303);
  });

  it('still accepts Basic credentials (scripts)', async () => {
    const r = await proxy(req('/en', { headers: { authorization: 'Basic ' + btoa(`any:${PW}`) } }));
    expect(r.headers.get('x-middleware-next')).toBe('1');
  });
});

describe('/preview-login', () => {
  const form = (password: string, next = '/en/watches') =>
    req('/preview-login', { method: 'POST', body: new URLSearchParams({ password, next }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });

  it('shows the form and escapes the destination', async () => {
    const r = await GET(req('/preview-login?next=/en"><script>'));
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('type="password"');
    expect(html).not.toContain('<script>');
  });

  it('sets an HttpOnly Secure cookie and returns to the page on the right password', async () => {
    const r = await POST(form(PW));
    expect(r.status).toBe(303);
    expect(new URL(r.headers.get('location')!).pathname).toBe('/en/watches');
    const c = r.cookies.get(PREVIEW_COOKIE)!;
    expect(c.value).toBe(await previewToken(PW));
    expect(c.httpOnly).toBe(true);
    expect(c.secure).toBe(true);
    expect(c.value).not.toContain(PW);
  });

  it('sets no cookie on a wrong password', async () => {
    const r = await POST(form('wrong'));
    expect(r.status).toBe(303);
    expect(new URL(r.headers.get('location')!).searchParams.get('e')).toBe('1');
    expect(r.cookies.get(PREVIEW_COOKIE)).toBeUndefined();
  });

  it('does not exist without PREVIEW_PASSWORD', async () => {
    delete process.env.PREVIEW_PASSWORD;
    expect((await GET(req('/preview-login'))).status).toBe(404);
    expect((await POST(form(PW))).status).toBe(404);
  });
});

describe('safeNext', () => {
  it('keeps same-site paths and drops everything else', () => {
    expect(safeNext('/ar/watches?page=2')).toBe('/ar/watches?page=2');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/preview-login', '', null]) {
      expect(safeNext(bad)).toBe('/');
    }
  });
});
