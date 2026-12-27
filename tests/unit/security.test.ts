import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { makeEnv } from './fake-env';

// Security fixes: cloud captures (no cookies, held, /img/ only for capture rows), security headers, the upload token,
// manual edits that never delete from R2, generic errors, malformed /img/ paths, the voice guide's allowed origins.

// src/index.ts pulls in Cloudflare-only modules; stand them in so fetch() can run under Node.
vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {}, DurableObject: class {} }));
vi.mock('agents', () => ({ routeAgentRequest: vi.fn(async () => new Response('agent', { status: 200 })), Agent: class {} }));
vi.mock('../../src/voice', () => ({ PortalVoiceAgent: class {}, expireLegacyRoom: vi.fn(async () => undefined) }));

const { default: worker } = await import('../../src/index');
const { handleApi, handleImage, timingSafeEqual, hasUploadToken, isWellFormedImageKey } = await import('../../src/api');
const { SECURITY_HEADERS, CSP_REPORT_ONLY, headersFile, withSecurityHeaders } = await import('../../src/security-headers');
const { isAllowedVoiceOrigin } = await import('../../src/voice-room');

const ROOT = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const ORIGIN = 'https://ai-portal-library.dev';
const TOKEN = { authorization: 'Bearer test-token' };
const ROOM = '0b6f3c2e-8f1a-4c3d-9e2b-7a5d4c3b2a19';
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

let t: ReturnType<typeof makeEnv>;
const req = (path: string, init: RequestInit = {}) => new Request(`${ORIGIN}${path}`, init);
const img = (path: string, init: RequestInit = {}) => handleImage(req(path, init), t.env);

beforeEach(() => {
  t = makeEnv();
  (t.env as unknown as { ASSETS: unknown }).ASSETS = {
    async fetch() { return new Response('body{}', { headers: { 'content-type': 'text/css' } }); },
  };
  t.db.exec(`INSERT INTO weeks (week, label, created_at) VALUES ('2026-11-02', 'w', '2026-11-02T00:00:00Z')`);
});

function addCapture(id: string, key: string, held: number, mobile: string | null = null) {
  t.db.prepare(`INSERT INTO captures (id, week, slug, portal, company, url, brand, r2_key, r2_key_mobile, status, captured_at, held)
                VALUES (?, '2026-11-02', 'claude', 'Claude', 'Anthropic', 'https://claude.ai/', '#000', ?, ?, 'ok', '2026-11-02T09:00:00Z', ?)`)
    .run(id, key, mobile, held);
  t.r2.set(key, new Uint8Array(200).fill(1));
  if (mobile) t.r2.set(mobile, new Uint8Array(200).fill(2));
}

describe('1. cloud captures', () => {
  it('no cookie injection is left in the capture code or the API', () => {
    const capture = read('src/capture.ts');
    for (const s of ['setCookie', 'COOKIES_', 'loadCookies', 'hasCookieSecret', 'cookieSecretName']) expect(capture, s).not.toContain(s);
    expect(read('src/api.ts')).not.toContain('hasCookies');
  });

  it('storeCapture holds every capture, cloud or local, desktop or mobile', () => {
    const capture = read('src/capture.ts');
    expect(capture).toContain('held: 1,');
    expect(capture).toContain('upsertMobileCapture(env, week, portal, mobileKey, plan, true)');
    expect(capture).not.toMatch(/held: source === "local"/);
  });

  it('/img/shots/ serves a key only when a released capture row uses it', async () => {
    addCapture('claude-2026-11-02', 'shots/2026-11-02/claude.png', 0, 'shots/2026-11-02/claude.mobile.png');
    expect((await img('/img/shots/2026-11-02/claude.png')).status).toBe(200);
    expect((await img('/img/shots/2026-11-02/claude.mobile.png')).status).toBe(200);
    expect((await img('/img/shots/2026-11-02/claude.png')).headers.get('cache-control')).toBe('public, max-age=86400');
  });

  it('a held row\'s key is served with the token only, never cached', async () => {
    addCapture('claude-2026-11-02', 'shots/2026-11-02/claude.png', 1);
    expect((await img('/img/shots/2026-11-02/claude.png')).status).toBe(404);
    expect((await img('/img/shots/2026-11-02/claude.png', { headers: { authorization: 'Bearer wrong' } })).status).toBe(404);
    const ok = await img('/img/shots/2026-11-02/claude.png', { headers: TOKEN });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
  });

  it('a shots/ object no capture row uses is never served, not even with the token, and stays in R2', async () => {
    t.r2.set('shots/2026-11-02/orphan.png', new Uint8Array(200).fill(9));
    expect((await img('/img/shots/2026-11-02/orphan.png')).status).toBe(404);
    expect((await img('/img/shots/2026-11-02/orphan.png', { headers: TOKEN })).status).toBe(404);
    expect(t.r2.has('shots/2026-11-02/orphan.png')).toBe(true);
  });

  it('a key used by a held row and a released row is public', async () => {
    addCapture('claude-2026-11-02', 'shots/shared.png', 1);
    t.db.prepare(`INSERT INTO captures (id, week, slug, portal, company, url, brand, r2_key, status, captured_at, held)
                  VALUES ('x', '2026-11-02', 'claude', 'Claude', 'A', 'u', '#000', 'shots/shared.png', 'ok', 'now', 0)`).run();
    expect((await img('/img/shots/shared.png')).status).toBe(200);
  });

  it('archive/ copies are still never served', async () => {
    t.r2.set('archive/shots/2026-11-02/claude.png.20261102T000000Z.png', new Uint8Array(200));
    expect((await img('/img/archive/shots/2026-11-02/claude.png.20261102T000000Z.png', { headers: TOKEN })).status).toBe(404);
  });
});

describe('3. security headers', () => {
  const expectHeaders = (res: Response, name: string) => {
    for (const [h, v] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(h), `${name}: ${h}`).toBe(v);
  };

  it('every Worker response carries them: API, images, errors, redirects and static files through ASSETS', async () => {
    addCapture('claude-2026-11-02', 'shots/2026-11-02/claude.png', 0);
    for (const path of ['/api/health', '/api/nope', '/img/shots/2026-11-02/claude.png', '/img/missing.png', '/styles.css']) {
      expectHeaders(await worker.fetch!(req(path) as never, t.env as never, ctx), path);
    }
    const redirect = await worker.fetch!(new Request('https://www.ai-portal-library.dev/x') as never, t.env as never, ctx);
    expect(redirect.status).toBe(301);
    expectHeaders(redirect, 'www redirect');
  });

  it('static files get the same headers from public/_headers', () => {
    expect(read('public/_headers')).toBe(headersFile());
    expect(read('public/_headers')).toMatch(/^\/\*$/m);
  });

  it('nosniff, referrer policy, HSTS without preload, no framing', () => {
    expect(SECURITY_HEADERS['x-content-type-options']).toBe('nosniff');
    expect(SECURITY_HEADERS['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(SECURITY_HEADERS['strict-transport-security']).toMatch(/^max-age=\d{8,}$/);
    expect(SECURITY_HEADERS['strict-transport-security']).not.toMatch(/preload/);
    // frame-ancestors does nothing in a Report-Only policy, so it is enforced on its own.
    expect(SECURITY_HEADERS['content-security-policy']).toBe("frame-ancestors 'none'");
    expect(SECURITY_HEADERS['x-frame-options']).toBe('DENY');
  });

  it('Permissions-Policy keeps the microphone for our own pages and turns off the rest', () => {
    const pp = SECURITY_HEADERS['permissions-policy'];
    expect(pp).toContain('microphone=(self)');
    for (const f of ['camera=()', 'geolocation=()', 'payment=()']) expect(pp).toContain(f);
  });

  it('the CSP is Report-Only and allows GA, Clarity, Cloudflare Web Analytics, inline scripts and the voice guide', () => {
    expect(SECURITY_HEADERS['content-security-policy-report-only']).toBe(CSP_REPORT_ONLY);
    const d = Object.fromEntries(CSP_REPORT_ONLY.split('; ').map((p) => { const [k, ...v] = p.split(' '); return [k, v]; }));
    for (const host of ['https://www.googletagmanager.com', 'https://www.clarity.ms', 'https://scripts.clarity.ms', 'https://static.cloudflareinsights.com', "'unsafe-inline'", "'self'", 'blob:']) {
      expect(d['script-src'], host).toContain(host);
    }
    for (const host of ["'self'", 'https://*.google-analytics.com', 'https://*.clarity.ms', 'https://cloudflareinsights.com']) expect(d['connect-src'], host).toContain(host);
    expect(d['font-src']).toEqual(["'self'"]);
    expect(d['media-src']).toContain('mediastream:');
    expect(d['object-src']).toEqual(["'none'"]);
    // Every host the consent script loads is allowed.
    const consent = read('public/consent.js');
    for (const m of consent.matchAll(/https:\/\/([a-z0-9.-]+)\//g)) expect(d['script-src'].some((s: string) => s.includes(m[1]))).toBe(true);
  });

  it('a WebSocket upgrade passes through untouched', () => {
    const ws = { status: 101, webSocket: {}, headers: new Headers() } as unknown as Response;
    expect(withSecurityHeaders(ws)).toBe(ws);
  });
});

describe('4. upload token', () => {
  const app = read('public/app.js');

  it('is never kept in sessionStorage or written into a value attribute', () => {
    expect(app).not.toMatch(/sessionStorage\.(setItem|getItem)\(\s*["']manualUploadToken/);
    expect(app).not.toMatch(/value="\$\{[^}]*[Tt]oken/);
    expect(app).toContain('sessionStorage.removeItem("manualUploadToken")');
    // The form body never carries it: only the Authorization header does.
    expect(app).toContain('fd.delete("token")');
  });

  it('timingSafeEqual is a correct comparison', async () => {
    expect(await timingSafeEqual('test-token', 'test-token')).toBe(true);
    for (const other of ['test-tokeN', 'test-toke', 'test-token-', '', 'x']) expect(await timingSafeEqual(other, 'test-token'), other).toBe(false);
  });

  it('the token checks use it, never ===', async () => {
    const api = read('src/api.ts');
    expect(api).not.toMatch(/token\s*[!=]==\s*expected/);
    expect(api).toContain('timingSafeEqual(token, expected)');
    expect(await hasUploadToken(req('/', { headers: TOKEN }), t.env)).toBe(true);
    expect(await hasUploadToken(req('/', { headers: { authorization: 'Bearer ' } }), t.env)).toBe(false);
    expect(await hasUploadToken(req('/'), t.env)).toBe(false);
  });
});

describe('5. /api/manual/edit', () => {
  const k1 = 'manual/claude/m1-0.desktop.png';
  const k2 = 'manual/claude/m1-1.desktop.png';
  beforeEach(() => {
    t.db.prepare(`INSERT INTO manual_shots (id, slug, portal, device, description, r2_key, images, created_at) VALUES ('m1', 'claude', 'Claude', 'desktop', 'd', ?, ?, '2026-11-02T00:00:00Z')`)
      .run(k1, JSON.stringify([k1, k2]));
    t.r2.set(k1, new Uint8Array(200).fill(1));
    t.r2.set(k2, new Uint8Array(200).fill(2));
  });

  it('removing an image keeps the file in R2 but stops serving it', async () => {
    expect((await img(`/img/${k2}`)).status).toBe(200);
    const fd = new FormData();
    fd.set('id', 'm1');
    fd.set('description', 'd');
    fd.set('keep', JSON.stringify([k1]));
    const res = await handleApi(req('/api/manual/edit', { method: 'POST', headers: TOKEN, body: fd }), t.env, ctx);
    expect(res.status).toBe(200);
    expect(t.r2.has(k2)).toBe(true);
    expect((await img(`/img/${k2}`)).status).toBe(404);
    expect((await img(`/img/${k2}`, { headers: TOKEN })).status).toBe(404);
    expect((await img(`/img/${k1}`)).status).toBe(200);
  });

  it('nothing in the Worker deletes from R2', () => {
    for (const f of ['src/api.ts', 'src/capture.ts', 'src/visuals.ts', 'src/index.ts']) expect(read(f), f).not.toMatch(/SHOTS\.delete/);
  });
});

describe('6. errors, malformed /img/ paths, /api/auth/status', () => {
  it('an error inside a route is logged and answered with a generic message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { ...t.env, DB: { prepare() { throw new Error('D1 secret detail: table xyz'); } } };
    const res = await worker.fetch!(req('/api/portals') as never, env as never, ctx);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: 'server error' });
    expect(body).not.toContain('secret detail');
    expect(spy.mock.calls.flat().map(String).join(' ')).toContain('secret detail');
    spy.mockRestore();
  });

  it('malformed /img/ paths are a 400', async () => {
    for (const p of ['/img/%E0%A4%A', '/img/%2e%2e/secret.png', '/img/shots/..%2Fx.png', '/img/shots//x.png', '/img/%00x.png', '/img/shots/a%5Cb.png', '/img/']) {
      expect((await img(p)).status, p).toBe(400);
    }
    expect(isWellFormedImageKey('shots/2026-11-02/claude.mobile.local.png')).toBe(true);
    expect(isWellFormedImageKey('visuals/2026-11-02/claude.png')).toBe(true);
    expect(isWellFormedImageKey('insights/insight-1-abc-0.png')).toBe(true);
    expect(isWellFormedImageKey('x'.repeat(513))).toBe(false);
  });

  it('/api/auth/status needs the token and says nothing about secrets', async () => {
    expect((await handleApi(req('/api/auth/status'), t.env, ctx)).status).toBe(401);
    const ok = await handleApi(req('/api/auth/status', { headers: TOKEN }), t.env, ctx);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
  });

  it('a missing UPLOAD_TOKEN secret is logged, not named in the response', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { ...t.env, UPLOAD_TOKEN: undefined };
    const res = await handleApi(req('/api/auth/status', { headers: TOKEN }), env as never, ctx);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('UPLOAD_TOKEN');
    spy.mockRestore();
  });
});

describe('2. voice guide origins', () => {
  const ws = (origin: string | null, host = 'ai-portal-library.dev') =>
    new Request(`https://${host}/agents/portal-voice-agent/${ROOM}`, { headers: { upgrade: 'websocket', ...(origin ? { origin } : {}) } });

  it('allows our own hosts, the host the request went to, and localhost', () => {
    for (const o of ['https://ai-portal-library.dev', 'https://www.ai-portal-library.dev', 'http://localhost:8787', 'http://127.0.0.1:8787']) {
      expect(isAllowedVoiceOrigin(ws(o)), o).toBe(true);
    }
    expect(isAllowedVoiceOrigin(ws('https://ai-portal-library.example.workers.dev', 'ai-portal-library.example.workers.dev'))).toBe(true);
  });

  it('refuses other sites, lookalikes, plain http and a WebSocket with no Origin', () => {
    for (const o of ['https://evil.example', 'https://ai-portal-library.dev.evil.example', 'http://ai-portal-library.dev', 'null', 'https://other.workers.dev']) {
      expect(isAllowedVoiceOrigin(ws(o)), o).toBe(false);
    }
    expect(isAllowedVoiceOrigin(ws(null))).toBe(false);
  });

  it('the Worker answers 403 before the request reaches a Durable Object', async () => {
    const bad = await worker.fetch!(ws('https://evil.example') as never, t.env as never, ctx);
    expect(bad.status).toBe(403);
    const good = await worker.fetch!(ws(ORIGIN) as never, t.env as never, ctx);
    expect(good.status).toBe(200);
  });
});
