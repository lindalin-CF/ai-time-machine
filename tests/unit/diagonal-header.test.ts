import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { openSite } from './analytics-page';
import { heroFixture } from './hero-fixture';

// The homepage hero's card row in the browser (public/diagonal-header.js, markup from src/hero.ts).

/** Runs before the page: logs every selection change with whether the black card's date and the viewer agree. */
const RECORD = `(() => {
  window.__sel = [];
  document.addEventListener('DOMContentLoaded', () => {
    const svg = document.querySelector('svg.dh-scene[role]');
    if (!svg) return;
    new MutationObserver(() => {
      const cards = [...svg.querySelectorAll('.dh-week')].reverse();
      const i = Number(svg.dataset.selected), on = svg.querySelector('.dh-week.is-on');
      const shot = cards[i].dataset.shot, href = svg.querySelector('.dh-viewer image').getAttribute('href');
      window.__sel.push({ i, t: performance.now(), onIsSelected: on === cards[i], shotOk: shot === href,
        loaded: performance.getEntriesByType('resource').some((e) => e.name.endsWith(shot)) });
    }).observe(svg, { attributes: true, attributeFilter: ['data-selected'] });
  });
})();`;
type Sel = { i: number; t: number; onIsSelected: boolean; shotOk: boolean; loaded: boolean };
const log = (page: Page) => page.evaluate(() => (window as unknown as { __sel: Sel[] }).__sel);
const selected = (page: Page) => page.evaluate(() => Number(document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected));
const mode = (page: Page) => page.locator('.dh').getAttribute('data-slideshow');
const visits = (page: Page) => page.evaluate(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.visits!.split(' ').map(Number));

/** Screen point of (x, y) in card i's coordinates at its resting place, with the current selection. */
const restPoint = (page: Page, i: number, x: number, y: number) => page.evaluate(([i, x, y]) => {
  const svg = document.querySelector<SVGElement>('svg.dh-scene[role]')!;
  const sel = Number(svg.dataset.selected);
  const left = (i + 1) * 36 + (i >= sel ? 40 : 0);
  const p = new DOMPoint(left + x, y).matrixTransform((svg.querySelector('.dh-row') as SVGGraphicsElement).getScreenCTM()!);
  return { x: p.x, y: p.y };
}, [i, x, y]);

describe('diagonal header (browser)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it('holding the pointer near a card\'s lower edge selects it once: the hit areas stay still while the card rises', async () => {
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference' });
    await page.waitForFunction(() => document.querySelector('.dh')?.getAttribute('data-slideshow') === 'running');
    const target = (await selected(page)) > 2 ? 2 : 8;
    // y=250 of the card, inside the strip of it that shows behind the card in front.
    const p = await restPoint(page, target, 226, 250);
    const before = (await log(page)).length;
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(3000);
    expect((await log(page)).slice(before).map((s) => s.i)).toEqual([target]);
    expect(await selected(page)).toBe(target);
    await page.context().close();
  });

  for (const real of [16, 20, 30]) {
    it(`visits only cards whose date is fully inside the panel, with ${real} real weeks`, async () => {
      for (const width of [1440, 1024, 768, 390, 320]) {
        // Reduced motion: cards move without a transition, so each one can be measured at once.
        const page = await openSite(browser, '', { width, hero: heroFixture(real), reducedMotion: 'reduce' });
        await page.waitForFunction(() => !!document.querySelector<SVGElement>('svg.dh-scene[role]')?.dataset.visits);
        const v = await visits(page);
        const m = await page.evaluate(async () => {
          const panel = document.querySelector('.dh')!.getBoundingClientRect();
          const svg = document.querySelector<SVGElement>('svg.dh-scene[role]')!;
          const cards = [...svg.querySelectorAll<SVGElement>('.dh-week')].reverse();
          const out: { i: number; dateIn: boolean; focusable: boolean; cornersIn: number }[] = [];
          for (const [i, c] of cards.entries()) {
            if (!c.matches('a')) continue;
            const focusable = c.getAttribute('tabindex') !== '-1';
            // Select it as a visitor would (focus), or straight through the same event for cards that can't be focused.
            c.dispatchEvent(new Event('focus'));
            await new Promise((r) => { const t0 = performance.now(); const wait = () => (Number(svg.dataset.selected) === i || performance.now() - t0 > 1500 ? r(null) : requestAnimationFrame(wait)); wait(); });
            const d = c.querySelector('text')!.getBoundingClientRect();
            const f = c.querySelector('.dh-face')!.getBoundingClientRect();
            const corners = [[f.left, f.top], [f.right, f.top], [f.left, f.bottom], [f.right, f.bottom]];
            out.push({
              i, focusable,
              dateIn: d.left >= panel.left - 0.5 && d.right <= panel.right + 0.5 && d.top >= panel.top - 0.5 && d.bottom <= panel.bottom + 0.5,
              cornersIn: corners.filter(([x, y]) => x > panel.left && x < panel.right && y > panel.top && y < panel.bottom).length,
            });
          }
          return out;
        });
        const label = `${real} weeks at ${width}px`;
        if (width <= 390) {
          // Phones: cards 3 to 9, as in the design (all of their dates fit).
          expect(v, label).toEqual([3, 4, 5, 6, 7, 8, 9]);
          expect(m.filter((c) => v.includes(c.i)).every((c) => c.dateIn), label).toBe(true);
        } else {
          expect(v, label).toEqual(m.filter((c) => c.dateIn).map((c) => c.i));
        }
        // Never a cut-off date; a card whose lifted face's box has a corner on the panel can be focused.
        for (const c of m) if (c.cornersIn > 0) expect(c.focusable, `${label}, card ${c.i}`).toBe(true);
        if (width === 1440) {
          // 16 weeks all fit; with more, the slideshow stops at the last card whose date fits (the 19th real week's
          // date ends just inside the panel), always the newest cards first.
          if (real === 16) expect(v, label).toHaveLength(16);
          else expect(v, label).toEqual(Array.from({ length: 19 }, (_, i) => i));
          if (real === 30) expect(m.filter((c) => !c.focusable).length, label).toBeGreaterThan(0);
        }
        await page.context().close();
      }
    }, 60_000);
  }

  it('changes the black card, its date and the screenshot together, after the screenshot has loaded', async () => {
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference', imgDelay: 1500 });
    const start = await selected(page);
    await page.waitForFunction(() => (window as unknown as { __sel: unknown[] }).__sel.length >= 2, null, { timeout: 12_000 });
    const l = await log(page);
    expect(l.every((s) => s.onIsSelected && s.shotOk && s.loaded)).toBe(true);
    // The next older week, in order.
    expect(l.slice(0, 2).map((s) => s.i)).toEqual([start + 1, start + 2]);
    // With the screenshot 1.5s late, nothing changed at 2.4s: the first change waited for it.
    expect(l[0].t).toBeGreaterThan(2400);
    await page.context().close();
  });

  it('loads the first screenshot with the page and only the next one after it', async () => {
    const urls: string[] = [];
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), reducedMotion: 'no-preference' });
    page.on('request', (r) => { if (r.url().includes('/claude.local.png')) urls.push(r.url()); }); // not the Library cards' screenshots
    await page.reload();
    await page.waitForTimeout(1500);
    expect(new Set(urls).size).toBe(2);
    await page.context().close();
  });

  it('returns to the newest week after the oldest it visits', async () => {
    const page = await openSite(browser, '', { width: 390, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference', clock: true });
    await page.waitForFunction(() => document.querySelector('.dh')?.getAttribute('data-slideshow') === 'running');
    await page.clock.runFor(2400 * 8);
    await page.waitForFunction(() => (window as unknown as { __sel: unknown[] }).__sel.length >= 7);
    // Phones start at card 4 and go 5 ... 9, then back to 3.
    expect((await log(page)).map((s) => s.i).slice(0, 7)).toEqual([5, 6, 7, 8, 9, 3, 4]);
    await page.context().close();
  });

  it('pause stops and restarts the slideshow and changes its label', async () => {
    const page = await openSite(browser, '', { width: 1024, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference' });
    const pause = page.locator('.dh-pause');
    await expect.poll(() => pause.getAttribute('aria-label')).toBe('Pause the weekly slideshow');
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Play the weekly slideshow');
    expect(await mode(page)).toBe('paused');
    const n = (await log(page)).length;
    await page.waitForTimeout(3000);
    expect((await log(page)).length).toBe(n);
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Pause the weekly slideshow');
    expect(await mode(page)).toBe('running');
    await page.waitForFunction((n) => (window as unknown as { __sel: unknown[] }).__sel.length > n, n, { timeout: 4000 });
    await page.context().close();
  });

  it('holds for 4 seconds after a hover, then carries on', async () => {
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'no-preference', clock: true });
    await page.waitForFunction(() => document.querySelector('.dh')?.getAttribute('data-slideshow') === 'running');
    const p = await restPoint(page, 1, 226, 150);
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === '1');
    await page.mouse.move(5, 5);
    await page.clock.runFor(3900);
    expect(await selected(page)).toBe(1);
    await page.clock.runFor(2400);
    await page.waitForFunction(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === '2');
    await page.context().close();
  });

  it('does not advance while the tab is hidden or the Library view is not shown', async () => {
    const hidden = `Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => !!window.__hidden });`;
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), initScript: RECORD + hidden, reducedMotion: 'no-preference' });
    await expect.poll(() => mode(page)).toBe('running');
    await page.evaluate(() => { (window as unknown as { __hidden: boolean }).__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
    expect(await mode(page)).toBe('stopped');
    const n = (await log(page)).length;
    await page.waitForTimeout(3000);
    expect((await log(page)).length).toBe(n);
    await page.evaluate(() => { (window as unknown as { __hidden: boolean }).__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    expect(await mode(page)).toBe('running');
    // Another view: the hero has no layout, so its timer is cleared.
    await page.locator('.topnav-link[data-nav="compare"]').click();
    await expect.poll(() => mode(page)).toBe('stopped');
    await page.locator('.topnav-link[data-nav="gallery"]').click();
    await expect.poll(() => mode(page)).toBe('running');
    await page.context().close();
  });

  it('with reduced motion: no slideshow, no transition, no pause button; hover still selects', async () => {
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), initScript: RECORD, reducedMotion: 'reduce' });
    await expect.poll(() => mode(page)).toBe('still');
    expect(await page.locator('.dh-pause').isVisible()).toBe(false);
    expect(await page.locator('.dh-move').first().evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
    await page.waitForTimeout(3000);
    expect(await log(page)).toEqual([]);
    const p = await restPoint(page, 2, 226, 150);
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === '2');
    await page.context().close();
  });

  it('every card with a capture is a named link reachable by keyboard, with a visible focus outline; blank cards are hidden', async () => {
    const page = await openSite(browser, '', { width: 1440, hero: heroFixture(16), reducedMotion: 'reduce' });
    const links = page.locator('svg.dh-scene a.dh-week');
    expect(await links.count()).toBe(16);
    expect(await links.last().getAttribute('aria-label')).toBe('Claude, week of December 14, 2026');
    expect(await page.locator('svg.dh-scene .dh-week.is-empty[aria-hidden="true"]').count()).toBe(3);
    expect(await page.locator('svg.dh-scene .dh-week.is-empty[href]').count()).toBe(0);
    // Keyboard: from the newest card, Shift+Tab goes to the next older one and selects it.
    await links.last().focus();
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === '1');
    const focused = await page.evaluate(() => {
      const a = document.activeElement!, face = a.querySelector('.dh-face')!;
      return { label: a.getAttribute('aria-label'), width: getComputedStyle(face).strokeWidth, stroke: getComputedStyle(face).stroke };
    });
    expect(focused).toEqual({ label: 'Claude, week of December 7, 2026', width: '5px', stroke: 'rgb(255, 248, 236)' });
    // Changes are not announced.
    expect(await page.locator('.hero [aria-live]').count()).toBe(0);
    await page.context().close();
  });

  it('shows no horizontal scroll and keeps the copy clear of the cards at the five widths', async () => {
    for (const width of [1440, 1024, 768, 390, 320]) {
      const page = await openSite(browser, '', { width, hero: heroFixture(16), reducedMotion: 'reduce', stats: { screenshots: 277, portals: 15, weeks: 19 } });
      const m = await page.evaluate(() => {
        const panel = document.querySelector('.dh')!.getBoundingClientRect();
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        // The stats are hidden on phones (panel under 560px); what shows must fit.
        const copy = ['.dh-sub', '.dh .stats'].filter((sel) => document.querySelector(sel)!.checkVisibility()).map(r);
        // Every card's face (and the viewer) as a screen quad.
        const quads = [...document.querySelectorAll<SVGGraphicsElement>('.dh-face, .dh-viewer .dh-back')].map((f) => {
          const m = f.getScreenCTM()!;
          return [[0, 0], [236, 0], [236, 300], [0, 300]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
        });
        const inQuad = (x: number, y: number, q: DOMPoint[]) => q.every((p, k) => {
          const n = q[(k + 1) % 4];
          return (n.x - p.x) * (y - p.y) - (n.y - p.y) * (x - p.x) >= 0;
        });
        // Text lines of the sentence and the stats: corners and centre.
        const range = document.createRange();
        const lines = [...document.querySelectorAll('.dh-sub, .dh .stat dd, .dh .stat dt')].flatMap((el) => { range.selectNodeContents(el); return [...range.getClientRects()]; });
        return {
          scroll: document.documentElement.scrollWidth > innerWidth,
          inside: copy.every((c) => c.left >= panel.left && c.right <= panel.right && c.top >= panel.top && c.bottom <= panel.bottom),
          overCard: lines.some((b) => [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom], [(b.left + b.right) / 2, (b.top + b.bottom) / 2]]
            .some(([x, y]) => quads.some((q) => inQuad(x, y, q)))),
        };
      });
      expect(m.scroll, `${width}px`).toBe(false);
      expect(m.inside, `${width}px`).toBe(true);
      expect(m.overCard, `${width}px`).toBe(false);
      await page.context().close();
    }
  }, 60_000);

  it('phones hide the stats and end the panel with the sentence; tablet and desktop show the live stats', async () => {
    for (const width of [320, 360, 375, 390, 430, 768, 1024, 1440]) {
      const page = await openSite(browser, '', { width, hero: heroFixture(16), reducedMotion: 'reduce', stats: { screenshots: 277, portals: 15, weeks: 19 } });
      const m = await page.evaluate(() => {
        const panel = document.querySelector('.dh')!.getBoundingClientRect(), sub = document.querySelector('.dh-sub')!;
        return {
          shown: document.querySelector('.dh .stats')!.checkVisibility(),
          values: [...document.querySelectorAll('.dh .stat dd')].map((d) => d.textContent!.trim()),
          height: panel.height,
          below: panel.bottom - sub.getBoundingClientRect().bottom,
          margin: getComputedStyle(sub).marginBottom,
        };
      });
      if (width < 560) {
        expect(m.shown, `${width}px`).toBe(false);
        // Nothing takes the stats' place: the sentence is last, with only the frame's 28px below it.
        expect(m.margin, `${width}px`).toBe('0px');
        expect(Math.round(m.below), `${width}px`).toBe(28);
        if (width === 390) expect(Math.abs(m.height - 633), '390px panel height').toBeLessThan(6);
      } else {
        expect(m.shown, `${width}px`).toBe(true);
        expect(m.values, `${width}px`).toEqual(['277', '15', '19']);
      }
      await page.context().close();
    }
  }, 60_000);

  it('phones: the title starts well below the top edge, clears the pause button, and no lifted card 3 to 9 touches it', async () => {
    for (const width of [320, 360, 375, 390, 430]) {
      const page = await openSite(browser, '', { width, hero: heroFixture(16), reducedMotion: 'no-preference' });
      await page.evaluate(() => document.fonts.ready);
      // The title's lines as screen quads (from its line boxes; the last reaches .13em lower for the "y"), and a
      // separating-axis distance between two convex quads (negative when they overlap).
      const setup = await page.evaluate(() => {
        const h1 = document.querySelector<HTMLElement>('.dh-title')!, cs = getComputedStyle(h1), m = new DOMMatrix(cs.transform);
        h1.style.transform = 'none';
        const hb = h1.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(h1);
        const rects = [...range.getClientRects()];
        h1.style.transform = '';
        const fs = parseFloat(cs.fontSize);
        const toS = (x: number, y: number) => { const p = new DOMPoint(x - hb.left, y - hb.bottom).matrixTransform(m); return { x: hb.left + p.x, y: hb.bottom + p.y }; };
        const w = window as unknown as { __title: { x: number; y: number }[][]; __gap: (a: { x: number; y: number }[], b: { x: number; y: number }[]) => number };
        w.__title = rects.map((q, i) => { const bot = q.bottom + (i === rects.length - 1 ? 0.13 * fs : 0); return [toS(q.left, q.top), toS(q.right, q.top), toS(q.right, bot), toS(q.left, bot)]; });
        w.__gap = (A, B) => {
          let best = -Infinity;
          for (const P of [A, B]) for (let k = 0; k < P.length; k++) {
            const p = P[k], q = P[(k + 1) % P.length], n = Math.hypot(q.y - p.y, p.x - q.x), a = { x: (q.y - p.y) / n, y: (p.x - q.x) / n };
            const span = (Z: { x: number; y: number }[]) => { const d = Z.map((z) => z.x * a.x + z.y * a.y); return [Math.min(...d), Math.max(...d)]; };
            const [a0, a1] = span(A), [b0, b1] = span(B);
            best = Math.max(best, b0 - a1, a0 - b1);
          }
          return best;
        };
        const panel = document.querySelector('.dh')!.getBoundingClientRect(), pb = document.querySelector('.dh-pause')!.getBoundingClientRect();
        const pause = [{ x: pb.left, y: pb.top }, { x: pb.right, y: pb.top }, { x: pb.right, y: pb.bottom }, { x: pb.left, y: pb.bottom }];
        return { panel: { left: panel.left, top: panel.top, right: panel.right }, pause: { left: pb.left, top: pb.top, right: pb.right, bottom: pb.bottom },
          pauseGap: Math.min(...w.__title.map((t) => w.__gap(t, pause))) };
      });
      // At 390px the highest letter sits about 65px below the panel's top edge: the first paper-coloured pixel row of
      // the panel (the title is the only paper above the cards), leaving out the pause button.
      if (width === 390) {
        const shot = (await page.screenshot()).toString('base64');
        const top = await page.evaluate(async ({ src, panel, pause }) => {
          const img = new Image(); img.src = src; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const x = c.getContext('2d')!; x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 0, c.width, c.height).data;
          for (let y = Math.ceil(panel.top) + 4; y < panel.top + 200; y++)
            for (let px = Math.ceil(panel.left) + 4; px < panel.right - 4; px++) {
              if (px >= pause.left - 4 && px <= pause.right + 4 && y >= pause.top - 4 && y <= pause.bottom + 4) continue;
              const i = (y * c.width + px) * 4;
              if (d[i] > 240 && d[i + 1] > 230 && d[i + 2] > 215) return y - panel.top;
            }
          return null;
        }, { src: `data:image/png;base64,${shot}`, panel: setup.panel, pause: setup.pause });
        expect(top).toBeGreaterThan(58);
        expect(top).toBeLessThan(72);
      }
      expect(setup.pauseGap, `${width}px pause`).toBeGreaterThan(8);
      for (let i = 3; i <= 9; i++) {
        await page.evaluate((i) => [...document.querySelectorAll('.dh-week')].reverse()[i].dispatchEvent(new Event('focus')), i);
        await page.waitForFunction((i) => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === String(i), i);
        await page.waitForTimeout(600); // the 500ms move
        const gap = await page.evaluate((i) => {
          const w = window as unknown as { __title: { x: number; y: number }[][]; __gap: (a: { x: number; y: number }[], b: { x: number; y: number }[]) => number };
          const m = [...document.querySelectorAll('.dh-week')].reverse()[i].querySelector<SVGGraphicsElement>('.dh-face')!.getScreenCTM()!;
          const q = [[0, 0], [236, 0], [236, 300], [0, 300]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
          return Math.min(...w.__title.map((t) => w.__gap(t, q)));
        }, i);
        expect(gap, `${width}px, card ${i}`).toBeGreaterThan(8);
      }
      await page.context().close();
    }
  }, 120_000);

  it('reserves the panel\'s height before any script runs, so nothing shifts', async () => {
    for (const width of [1440, 1024, 768, 390, 320]) {
      const heights: number[] = [];
      for (const javaScriptEnabled of [false, true]) {
        const page = await openSite(browser, '', { width, hero: heroFixture(16), javaScriptEnabled, stats: { screenshots: 277, portals: 15, weeks: 19 } });
        heights.push(await page.locator('.dh').evaluate((el) => el.getBoundingClientRect().height));
        // Without the script the first state is already complete: one card lifted and black, its screenshot in the viewer.
        if (!javaScriptEnabled) {
          expect(await page.locator('.dh-week.is-on').count()).toBe(1);
          expect(await page.locator('.dh-viewer image').getAttribute('href')).toBe(await page.locator('.dh-week.is-on').getAttribute('data-shot'));
        }
        await page.context().close();
      }
      expect(heights[1], `${width}px`).toBe(heights[0]);
      if (width === 1440) expect(heights[0]).toBe(600);
    }
  }, 60_000);
});
