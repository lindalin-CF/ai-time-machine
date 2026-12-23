import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { heroWeeks, heroHtml, heroImageUrl, startIndex, cardX, shortDate, HERO_PORTAL, HERO_SLOT, type HeroData } from '../../src/hero';
import { handleHomepage, renderHomepage } from '../../src/homepage';
import { invalidate } from '../../src/capture';
import { CACHE_VERSION } from '../../src/db';
import { makeEnv } from './fake-env';

// The homepage hero's data and first state, rendered by the Worker (src/hero.ts, src/homepage.ts).

const INDEX_HTML = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
let t: ReturnType<typeof makeEnv>;

function week(w: string) {
  t.db.exec(`INSERT OR IGNORE INTO weeks (week, label, created_at) VALUES ('${w}', 'Week of ${w}', '${w}T00:00:00Z')`);
}
function capture(slug: string, w: string, o: { status?: string; key?: string | null; held?: number } = {}) {
  week(w);
  const key = o.key === undefined ? `'shots/${w}/${slug}.local.png'` : o.key === null ? 'NULL' : `'${o.key}'`;
  t.db.exec(`INSERT INTO captures (id, week, slug, portal, company, url, brand, r2_key, status, captured_at, held)
             VALUES ('${slug}-${w}', '${w}', '${slug}', '${slug}', 'Co', 'https://x/', '#000000', ${key}, '${o.status ?? 'ok'}', '${w}T09:00:00Z', ${o.held ?? 0})`);
}

beforeEach(() => {
  t = makeEnv();
  t.db.exec(`INSERT INTO portals (slug, name, company, url, brand) VALUES ('gemini', 'Gemini', 'Google', 'https://gemini.google.com/', '#4285f4')`);
  for (const w of ['2026-07-20', '2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-09-07', '2026-09-21']) capture('claude', w);
  capture('gemini', '2026-09-14'); // a week Claude has no capture for
  capture('claude', '2026-09-28', { status: 'error' }); // a failed capture
  capture('claude', '2026-10-05', { key: null }); // no desktop screenshot
  capture('claude', '2026-10-12', { held: 1 }); // waiting for redaction: the whole week isn't public
  (t.env as unknown as { ASSETS: unknown }).ASSETS = {
    async fetch() { return new Response(INDEX_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } }); },
  };
});

describe('heroWeeks', () => {
  it('lists every public week newest first; test weeks and weeks without a desktop capture are blank; held weeks are left out', async () => {
    const d = (await heroWeeks(t.env))!;
    expect(d).toMatchObject({ slug: 'claude', name: 'Claude', latest: '2026-10-05' });
    expect(d.weeks.map((w) => [w.week, !!w.shot])).toEqual([
      ['2026-10-05', false], ['2026-09-28', false], ['2026-09-21', true], ['2026-09-14', false], ['2026-09-07', true],
      ['2026-08-24', true], ['2026-08-17', true], ['2026-08-10', false], ['2026-08-03', false], ['2026-07-20', false],
    ]);
    // The site's own screenshot URL (src/portal-page.ts shotUrl).
    expect(d.weeks[2].shot).toBe(`/img/shots/2026-09-21/claude.local.png?v=${Date.parse('2026-09-21T09:00:00Z')}`);
  });

  it('shows Claude by default, and a new week appears without a code change', async () => {
    expect(HERO_PORTAL).toBe('claude');
    expect((await heroWeeks(t.env))!.weeks).toHaveLength(10);
    capture('claude', '2026-10-19');
    await invalidate(t.env, '2026-10-19');
    const d = (await heroWeeks(t.env))!;
    expect(d.weeks[0]).toMatchObject({ week: '2026-10-19' });
    expect(d.weeks[0].shot).toBeTruthy();
  });

  it('has its own KV cache key, which invalidate() clears', async () => {
    await heroWeeks(t.env);
    expect(t.kv.has(`${CACHE_VERSION}:cache:hero-weeks`)).toBe(true);
    await invalidate(t.env, '2026-09-21');
    expect(t.kv.has(`${CACHE_VERSION}:cache:hero-weeks`)).toBe(false);
  });

  it('is null for a portal that does not exist', async () => {
    expect(await heroWeeks(t.env, 'nope')).toBeNull();
  });
});

const data = (n: number, blankFrom = n): HeroData => {
  const weeks = Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11, 14) - i * 7 * 864e5).toISOString().slice(0, 10);
    return { week: d, shot: i < blankFrom ? `/img/shots/${d}/claude.local.png?v=1` : null };
  });
  return { slug: 'claude', name: 'Claude', latest: weeks[0].week, weeks };
};

describe('heroHtml', () => {
  it('renders the first state: card 4 lifted and black, the viewer showing its screenshot', () => {
    const html = heroHtml(data(19, 16), 'localhost');
    expect(startIndex(data(19, 16).weeks)).toBe(4);
    const on = html.match(/<a class="dh-week is-on"[^>]*>/g)!;
    expect(on).toHaveLength(1);
    expect(on[0]).toContain('data-week="2026-11-16"');
    expect(html).toContain(`<g class="dh-move" style="transform:translate(${cardX(4, 4)}px,-92px)">`);
    expect(html).toContain('<image href="/img/shots/2026-11-16/claude.local.png?v=1" width="236" height="147.5"');
    expect(html).toContain('aria-label="Open Claude, week of November 16, 2026"');
    expect(html).toContain('<text x="222" y="180">Claude</text>');
  });

  it('names and links every card with a capture; blank cards have no link and are hidden from screen readers', () => {
    const html = heroHtml(data(19, 16), 'localhost');
    expect(html.match(/<a class="dh-week/g)).toHaveLength(16);
    expect(html.match(/<g class="dh-week is-empty" aria-hidden="true">/g)).toHaveLength(3);
    // The latest week goes to the portal's hub, as the Library cards link; older weeks to their weekly page.
    expect(html).toContain('href="/portals/claude" aria-label="Claude, week of December 14, 2026"');
    expect(html).toContain('href="/portals/claude/2026-11-16" aria-label="Claude, week of November 16, 2026"');
    // Oldest first, so the newest is painted on top.
    expect(html.indexOf('>Aug 31<')).toBeLessThan(html.indexOf('>Dec 14<'));
    expect(shortDate('2026-11-16')).toBe('Nov 16');
    expect(html).not.toContain('aria-live');
  });

  it('starts at the next older real week when card 4 is blank, and at the newest real week when none is older', () => {
    const weeks = data(8).weeks;
    weeks[4].shot = null; weeks[5].shot = null;
    expect(startIndex(weeks)).toBe(6);
    expect(startIndex(data(3).weeks)).toBe(0);
    expect(startIndex(data(3, 0).weeks)).toBe(-1);
    expect(heroHtml(data(3, 0), 'x')).not.toContain('dh-viewer');
  });

  it('serves the 800px transformed copy on the production host only', () => {
    expect(heroImageUrl('/img/shots/a.png?v=1', 'ai-portal-library.dev')).toBe('/cdn-cgi/image/width=800,fit=scale-down,format=auto,onerror=redirect/img/shots/a.png?v=1');
    expect(heroImageUrl('/img/shots/a.png?v=1', 'localhost')).toBe('/img/shots/a.png?v=1');
    expect(heroImageUrl('/img/shots/a.png?v=1', 'ai-portal-library.monthtest970509.workers.dev')).toBe('/img/shots/a.png?v=1');
    expect(heroHtml(data(6), 'ai-portal-library.dev')).toContain('data-shot="/cdn-cgi/image/width=800,');
  });

  it('has a pause button only when there are two screenshots to switch between', () => {
    expect(heroHtml(data(6), 'x')).toContain('aria-label="Pause the weekly slideshow"');
    expect(heroHtml(data(6, 1), 'x')).not.toContain('dh-pause');
  });
});

describe('server-rendered homepage hero', () => {
  it('keeps the static page\'s empty row when the hero has no data', () => {
    expect(INDEX_HTML).toContain(HERO_SLOT);
    const stats = { screenshots: 1, portals: 1, weeks: 1 };
    expect(renderHomepage(INDEX_HTML, stats, null)).toContain(HERO_SLOT);
  });

  it('fills in the card row and the live stats, with one h1, and the original screenshots off the production host', async () => {
    const html = await (await handleHomepage(new Request('https://x/'), t.env)).text();
    expect(html).not.toContain(HERO_SLOT);
    expect(html).toContain('aria-label="Claude, week by week"');
    expect(html.match(/<h1[\s>]/g)!.length).toBe(1 + 2); // the hero, plus Collection's and Compare's (hidden views)
    expect(html).toContain('<h1 class="dh-title">AI Interface Library</h1>');
    expect(html).toContain('<dd data-stat="weeks">10</dd>');
    expect(html).toMatch(/<image href="\/img\/shots\//);
  });

  it('asks the production host for the transformed copy', async () => {
    const html = await (await handleHomepage(new Request('https://ai-portal-library.dev/'), t.env)).text();
    expect(html).toMatch(/<image href="\/cdn-cgi\/image\/width=800,fit=scale-down,format=auto,onerror=redirect\/img\/shots\//);
  });

  it('still serves the page when the hero query fails', async () => {
    const db = t.env.DB as unknown as { prepare: (sql: string) => unknown };
    const prepare = db.prepare;
    db.prepare = (sql: string) => { if (sql.includes('c.r2_key IS NOT NULL')) throw new Error('boom'); return prepare(sql); };
    const res = await handleHomepage(new Request('https://x/'), t.env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(HERO_SLOT);
    expect(html).toContain('<dd data-stat="weeks">10</dd>');
  });
});
