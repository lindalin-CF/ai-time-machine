import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { handleChangelog } from '../../src/portal-page';
import { openSite } from './analytics-page';
import { heroFixture } from './hero-fixture';

// Side margins (public/styles.css --page-gap, --text-inset). Below 600px the hero panel, the filter bar, the cards and
// the footer share an 8px side gap, the menu button's right edge lines up with the panel's, and text sitting straight
// on the page background starts 16px from the screen edge. From 600px up the 20px / 40px / 80px gaps are as before.

const PHONES = [320, 360, 375, 390, 430];

/** Left and right distance of an element's box, and of its first text line, from the window's edges. */
const edges = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const b = el.getBoundingClientRect(), range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let text: DOMRect | undefined;
  while (!text && walker.nextNode()) { if (walker.currentNode.textContent!.trim()) { range.selectNodeContents(walker.currentNode); text = range.getClientRects()[0]; } }
  return { left: b.left, right: innerWidth - b.right, textLeft: text ? text.left : null };
});
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

describe('phone side margins (browser)', () => {
  let browser: Browser;
  const pages: Record<string, string> = {};
  beforeAll(async () => {
    browser = await chromium.launch();
    pages['/changelog'] = await handleChangelog(new Request('https://site.test/changelog')).text();
  });
  afterAll(async () => { await browser?.close(); });

  it('homepage: panels and cards 8px from the edges, bare text 16px, the menu button on the panel\'s right edge', async () => {
    for (const width of PHONES) {
      const page = await openSite(browser, '', { width, hero: heroFixture(16) });
      await page.locator('.grid .card').first().waitFor();
      for (const sel of ['.dh', '.controls', '.grid .card']) {
        const e = await edges(page, sel);
        expect([e.left, e.right], `${width}px ${sel}`).toEqual([8, 8]);
      }
      expect((await edges(page, '.topnav-toggle')).right, `${width}px menu button`).toBe(8);
      for (const sel of ['.wordmark', '.section-head h2', '.foot-left strong']) {
        expect((await edges(page, sel)).textLeft, `${width}px ${sel}`).toBe(sel === '.wordmark' ? 34 : 16); // the wordmark's text follows the dot
      }
      expect((await edges(page, '.wordmark')).left, `${width}px wordmark`).toBe(16);
      expect(await noSideScroll(page), `${width}px`).toBe(true);
      await page.context().close();
    }
  }, 60_000);

  it('390px: the hero panel is 374px wide and about 654px high', async () => {
    const page = await openSite(browser, '', { width: 390, hero: heroFixture(16) });
    const box = (await page.locator('.dh').boundingBox())!;
    expect(box.width).toBe(374);
    expect(Math.abs(box.height - 654)).toBeLessThan(6);
    await page.context().close();
  });

  it('the wordmark dot\'s glow is not clipped, and a long name still ends in an ellipsis before the menu button', async () => {
    for (const width of [320, 390, 700]) {
      const page = await openSite(browser, '', { width });
      expect(await page.locator('.wordmark').evaluate((el) => getComputedStyle(el).overflow), `${width}px`).toBe('visible');
      await page.locator('.wordmark-text').evaluate((el) => { el.textContent = 'AI Interface Library with a much longer name than any phone could fit on one line'; });
      const m = await page.evaluate(() => {
        const t = document.querySelector<HTMLElement>('.wordmark-text')!, btn = document.querySelector('.topnav-toggle')!.getBoundingClientRect();
        return { clipped: t.scrollWidth > t.clientWidth, ellipsis: getComputedStyle(t).textOverflow, gap: btn.width ? btn.left - t.getBoundingClientRect().right : null };
      });
      if (width < 641) {
        expect(m.clipped, `${width}px`).toBe(true);
        expect(m.ellipsis).toBe('ellipsis');
        expect(m.gap!, `${width}px`).toBeGreaterThanOrEqual(0);
      }
      expect(await noSideScroll(page), `${width}px`).toBe(true);
      await page.context().close();
    }
  }, 30_000);

  it.each(['#collection', '#compare'])('%s: the page title 16px in, no sideways scroll at phone widths', async (hash) => {
    for (const width of PHONES) {
      const page = await openSite(browser, hash, { width });
      await page.locator(hash === '#compare' ? '.analytics-title' : '.collection-title').waitFor();
      expect((await edges(page, hash === '#compare' ? '.analytics-title' : '.collection-title')).textLeft, `${width}px`).toBe(16);
      if (hash === '#compare') await page.locator('#anCanvasWrap .anc-card, #anCanvasWrap .an-mcard').first().waitFor();
      expect(await noSideScroll(page), `${width}px`).toBe(true);
      await page.context().close();
    }
  }, 60_000);

  it('server pages: text 16px in, the menu button 8px from the edge like the homepage\'s', async () => {
    for (const width of PHONES) {
      const page = await openSite(browser, 'changelog', { width, pages });
      expect((await edges(page, 'h1')).textLeft, `${width}px`).toBe(16);
      expect((await edges(page, '.wordmark')).left, `${width}px`).toBe(16);
      expect((await edges(page, '.topnav-toggle')).right, `${width}px`).toBe(8);
      expect(await noSideScroll(page), `${width}px`).toBe(true);
      await page.context().close();
    }
  }, 60_000);

  it('tablet and desktop keep their side gaps: 20px at 600 and 768px, 40px at 1024px, 80px from 1200px (100px at 1440px, centred in 1400px)', async () => {
    for (const [width, gap] of [[600, 20], [768, 20], [1024, 40], [1440, 100]]) {
      const page = await openSite(browser, '', { width, hero: heroFixture(16) });
      await page.locator('.grid .card').first().waitFor();
      expect((await edges(page, '.dh')).left, `${width}px panel`).toBe(gap);
      expect((await edges(page, '.section-head h2')).textLeft, `${width}px heading`).toBe(gap);
      expect((await edges(page, '.wordmark')).left, `${width}px wordmark`).toBe(gap);
      await page.context().close();
    }
  }, 60_000);
});
