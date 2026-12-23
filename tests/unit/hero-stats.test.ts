import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { openSite } from './analytics-page';
import { heroFixture } from './hero-fixture';

// The hero's three stats show the final values the Worker rendered into the page from the first paint, with no
// count-up (public/app.js renderStats only fills them in when the page came without them). Nothing in the hero moves
// while the page loads.

const STATS = { screenshots: 1234, portals: 17, weeks: 9 };
const FINAL = ['1234', '17', '9'];

/** Runs before the page: the numbers as shown and whether they are visible, every animation frame once styles.css is
 * in; layout shifts inside the hero are summed in __heroShift. */
const RECORD = `(() => {
  const frames = window.__statFrames = [];
  window.__heroShift = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.sources.some((s) => s.node && s.node.closest && s.node.closest('.hero'))) window.__heroShift += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
  const tick = () => {
    const dds = [...document.querySelectorAll('[data-stat]')];
    if (dds.length === 3 && document.querySelector('link[href="/styles.css"]')?.sheet) frames.push({
      shown: dds.map((d) => d.textContent), visible: dds.every((d) => getComputedStyle(d).visibility === 'visible'),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;
type Frame = { shown: string[]; visible: boolean };
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __statFrames: Frame[] }).__statFrames);

describe('hero stats', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it.each([[1440], [1024], [768], [390]])('at %ipx shows the final values from the first frame, without a count or a shift', async (width) => {
    const page = await openSite(browser, '', { width, stats: STATS, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference', statsDelay: 300 });
    await page.waitForTimeout(800);
    const frames = await recorded(page);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames.every((f) => f.visible && f.shown.join() === FINAL.join())).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __heroShift: number }).__heroShift)).toBe(0);
    await page.context().close();
  });

  it('screen readers read each label with its number, and nothing in the hero is announced', async () => {
    const page = await openSite(browser, '', { stats: STATS, hero: heroFixture(16) });
    expect(await page.locator('#stats').ariaSnapshot()).toBe([
      '- term: Screenshots', '- definition: "1234"', '- term: Portals tracked', '- definition: "17"', '- term: Weeks archived', '- definition: "9"',
    ].join('\n'));
    expect(await page.locator('.hero [aria-live]').count()).toBe(0);
    await page.context().close();
  });

  it('fills in the numbers from /api/stats when the page came without them', async () => {
    const page = await openSite(browser, '', { stats: undefined });
    await page.waitForFunction(() => document.querySelector('[data-stat="screenshots"]')!.textContent === '2');
    expect(await page.locator('[data-stat]').allTextContents()).toEqual(['2', '2', '1']);
    await page.context().close();
  });

  it('keeps the page\'s numbers when /api/stats fails', async () => {
    const page = await openSite(browser, '', { stats: STATS, initScript: `window.fetch = ((f) => (u, o) => String(u).includes('/api/stats') ? Promise.resolve(new Response('', { status: 500 })) : f(u, o))(window.fetch);` });
    await page.waitForTimeout(500);
    expect(await page.locator('[data-stat]').allTextContents()).toEqual(FINAL);
    await page.context().close();
  });
});
