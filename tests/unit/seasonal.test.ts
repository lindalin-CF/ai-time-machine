import { beforeEach, describe, expect, it } from 'vitest';
import { captureMetrics } from '../../src/capture-metrics';
import { handleChanges, handlePortalPage, handleFeed } from '../../src/portal-page';
import { handleWeeks } from '../../src/week-page';
import { handleLlmsFullTxt } from '../../src/aeo';
import { portalFacts } from '../../src/facts';
import { weekDigests, weekLine } from '../../src/weeks';
import { makeEnv } from './fake-env';
// @ts-expect-error -- plain browser module without type declarations
import { compareFindings } from '../../public/analytics-canvas.js';

// A seasonal effect is one N1 entry with status "changed", seasonal: true and a short seasonal_label. It is listed,
// labelled "Seasonal, may be temporary:", wherever menu changes are listed, but never counted as a lasting change.
const WEEK = '2026-12-21', PREV = '2026-12-14';
const LABEL = 'Christmas snow effect (desktop and mobile)';
const SEASONAL_LINE = `Seasonal, may be temporary: ${LABEL}`;
const NOTE = 'Private note about the snow: dots, band and icon.';

const design = { id: 'N1', change: 'removed', previous: 'Design', current: null, region: 'sidebar', status: 'changed', note: 'x' };
const snow = { id: 'N1', change: 'added', previous: null, current: 'snowflake icon', region: 'top bar', icon_only: true, status: 'changed', seasonal: true, seasonal_label: LABEL, note: NOTE };
const blobs = { id: 'N1', change: 'added', previous: null, current: 'two overlapping shapes', region: 'sidebar', icon_only: true, status: 'changed', note: 'x' };

function analysis(slug: string, week: string, changes: unknown[], previous = PREV) {
  return {
    guideline_version: '1.10.2', portal: slug, week, previous_week: previous, variant: 'desktop', status: 'ok',
    context: { color_scheme: 'dark' },
    metrics: [{ id: 'N1', value: [{ label: 'New chat', region: 'sidebar' }], sidebar: 'visible' }],
    changes_vs_previous: changes,
    summary: `This shows the desktop version of ${slug} for the week of ${week}, before scrolling. The message box stands out most.`,
  };
}

let t: ReturnType<typeof makeEnv>;

function addCapture(slug: string, name: string, week: string, a: unknown) {
  t.db.exec(`INSERT OR IGNORE INTO weeks (week, label, created_at) VALUES ('${week}', 'Week of ${week}', '${week}T00:00:00Z')`);
  t.db.prepare(`INSERT INTO captures (id, week, slug, portal, company, url, brand, r2_key, analysis, analysis_by, analysis_json, analysis_published_at, status, captured_at)
                VALUES (?, ?, ?, ?, 'Co', 'https://example.com/', '#000000', ?, ?, 'guideline-v1.10.2', ?, ?, 'ok', ?)`)
    .run(`${slug}-${week}`, week, slug, name, `shots/${week}/${slug}.local.png`, (a as { summary: string }).summary, JSON.stringify(a), `${week}T20:00:00Z`, `${week}T09:00:00Z`);
}

beforeEach(() => {
  t = makeEnv();
  for (const [i, [slug, name]] of [['claude', 'Claude'], ['muse', 'Muse'], ['pi', 'Pi']].entries()) {
    t.db.exec(`INSERT OR IGNORE INTO portals (slug, name, company, url, brand) VALUES ('${slug}', '${name}', 'Co', 'https://example.com/', '#000000')`);
    t.db.exec(`UPDATE portals SET sort_order = ${i} WHERE slug = '${slug}'`);
  }
  addCapture('claude', 'Claude', PREV, analysis('claude', PREV, [], '2026-12-07'));
  addCapture('claude', 'Claude', WEEK, analysis('claude', WEEK, [design, snow]));
  addCapture('muse', 'Muse', WEEK, analysis('muse', WEEK, [blobs]));
  // Pi has only a seasonal effect: listed, but not a product with changes.
  addCapture('pi', 'Pi', WEEK, analysis('pi', WEEK, [{ ...snow, seasonal_label: 'Holiday lights' }]));
});

const get = (handler: (r: Request, e: any) => Promise<Response>, path: string) => handler(new Request(`https://x${path}`), t.env);

describe('captureMetrics seasonalChanges', () => {
  const m = (changes: unknown[], extra: Record<string, unknown> = {}) =>
    captureMetrics({ slug: 'claude', week: WEEK, analysis_by: 'guideline-v1.10.2', analysis_json: JSON.stringify(analysis('claude', WEEK, changes)), ...extra })!;

  it('takes a seasonal entry out of navChanges and keeps only its label and region', () => {
    const r = m([design, snow]);
    expect(r.navChanges).toEqual({ previousWeek: PREV, items: [{ change: 'removed', previous: 'Design', current: null, region: 'sidebar' }] });
    expect(r.seasonalChanges).toEqual({ previousWeek: PREV, items: [{ label: LABEL, region: 'top bar' }] });
    expect(JSON.stringify(r)).not.toContain('snowflake');
    expect(JSON.stringify(r)).not.toContain(NOTE);
  });

  it('needs status changed and a short printable seasonal_label', () => {
    expect(m([{ ...snow, status: 'possibly_confounded' }]).seasonalChanges!.items).toEqual([]);
    expect(m([{ ...snow, seasonal_label: undefined }]).seasonalChanges!.items).toEqual([]);
    expect(m([{ ...snow, seasonal_label: 'x'.repeat(61) }]).seasonalChanges!.items).toEqual([]);
    // Neither list shows a seasonal entry without its label.
    expect(m([{ ...snow, seasonal_label: undefined }]).navChanges!.items).toEqual([]);
  });

  it('is empty when the account plan changed', () => {
    expect(m([design, snow], { plan: 'Pro', previous_plan: 'Free' }).seasonalChanges).toEqual({ previousWeek: PREV, items: [] });
  });
});

describe('seasonal effects on the site', () => {
  it('/changes lists the seasonal line after the menu change, and the new unlabelled icon wording', async () => {
    const html = await (await get(handleChanges, '/changes')).text();
    const items = [...html.matchAll(/<li><a href="[^"]+">([^<]+)<\/a><\/li>/g)].map((x) => x[1]);
    expect(items).toEqual([
      'Week of December 21, 2026 — Claude: the Design item no longer appears in the side menu.',
      `Week of December 21, 2026 — Claude: ${SEASONAL_LINE}.`,
      'Week of December 21, 2026 — Muse: a new unlabelled icon (two overlapping shapes) was added to the side menu.',
      'Week of December 21, 2026 — Pi: Seasonal, may be temporary: Holiday lights.',
    ]);
    expect(html).not.toContain('snowflake');
    expect(html).toContain('not counted as lasting menu changes');
  });

  it('keeps the count of products with changes and lists seasonal effects on the week page', async () => {
    const d = (await weekDigests(t.env as any)).find((x) => x.week === WEEK)!;
    expect(d.changed.map((p) => p.slug)).toEqual(['claude', 'muse']);
    expect(weekLine(d)).toBe('3 portals captured, 2 with changes');
    const html = await (await get(handleWeeks, `/weeks/${WEEK}`)).text();
    expect(html).toContain('2 of them had changes compared with the week before.');
    const claude = html.slice(html.indexOf('id="claude"'), html.indexOf('id="muse"'));
    expect(claude).toMatch(/<h3>Menu changes<\/h3>\s*<ul>\s*<li>Design removed from the side menu<\/li>/);
    expect(claude).toMatch(new RegExp(`<h3>Seasonal effects</h3>\\s*<ul>\\s*<li>${SEASONAL_LINE.replace(/[()]/g, '\\$&')}</li>`));
    expect(claude).not.toContain('snowflake');
    expect(html).toContain('A new unlabelled icon (two overlapping shapes) added to the side menu');
    expect(html).toMatch(/<a href="\/portals\/pi\/2026-12-21">Pi<\/a>: Seasonal, may be temporary: Holiday lights<\/p>/);
    const md = await (await get(handleWeeks, `/weeks/${WEEK}.md`)).text();
    expect(md).toContain(`### Seasonal effects\n\n- ${SEASONAL_LINE}`);
    expect(md).toContain('Pi: Seasonal, may be temporary: Holiday lights');
  });

  it('shows the seasonal effect on the portal page timeline and Markdown, after Design', async () => {
    const html = await (await get(handlePortalPage, `/portals/claude/${WEEK}`)).text();
    expect(html).toContain(`Design removed from the side menu; ${SEASONAL_LINE}`);
    const md = await (await get(handlePortalPage, `/portals/claude/${WEEK}.md`)).text();
    expect(md).toContain(`- The Design item no longer appears in the side menu.\n- ${SEASONAL_LINE}.`);
    expect(md).not.toContain('snowflake');
  });

  it('does not count a seasonal effect as a lasting change in /facts', async () => {
    const facts = await portalFacts(t.env as any);
    expect(facts.find((f) => f.slug === 'claude')!.latestChange).toEqual({ week: WEEK, phrases: ['Design removed from the side menu'] });
    expect(facts.find((f) => f.slug === 'pi')!.latestChange).toBeNull();
  });

  it('labels it in llms-full and leaves it out of the feed text', async () => {
    const full = await (await get(handleLlmsFullTxt, '/llms-full.txt')).text();
    expect(full).toContain(`Menu changes since the week of December 14, 2026: the Design item no longer appears in the side menu. ${SEASONAL_LINE}.`);
    expect(full).toContain('No menu changes since the week of December 14, 2026. Seasonal, may be temporary: Holiday lights.');
    const feed = await (await handleFeed(t.env as any)).text();
    expect(feed).not.toContain('snowflake');
  });

  it('adds the seasonal line to the Canvas week-over-week menu findings', () => {
    const card = (week: string, metrics: Record<string, unknown>) => ({ label: week, slug: 'claude', week, metrics });
    const older = card(PREV, { navItems: [] });
    const newer = card(WEEK, {
      navItems: [],
      navChanges: { previousWeek: PREV, items: [{ change: 'removed', previous: 'Design', current: null, region: 'sidebar' }] },
      seasonalChanges: { previousWeek: PREV, items: [{ label: LABEL, region: 'top bar' }] },
    });
    expect(compareFindings(older, newer).slice(0, 2)).toEqual([
      'The Design item no longer appears in the side menu.',
      `${SEASONAL_LINE}.`,
    ]);
  });
});
