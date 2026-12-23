import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { openSite } from './analytics-page';
import { heroFixture } from './hero-fixture';

// Christmas-week snow on the homepage hero, in the browser (public/snow.js; the Worker adds its script in the week,
// src/snow.ts). Each page here gets the script the way the Worker adds it (openSite({ snow: true })).

type Dot = { x: number; y: number; r: number; alpha: number; vx: number; vy: number };
const SNOWY = { hero: heroFixture(16, 3, true), snow: true, reducedMotion: 'no-preference' as const };

const snowState = (page: Page) => page.locator('.dh').getAttribute('data-snow');
const running = (page: Page) => page.waitForFunction(() => document.querySelector<HTMLElement>('.dh')?.dataset.snow === 'running', null, { timeout: 10_000 });
const dots = (page: Page) => page.evaluate(() => (document.querySelector('.dh-snow') as unknown as { dots: Dot[] }).dots.map((d) => ({ ...d })));
const panelBox = (page: Page) => page.evaluate(() => { const r = document.querySelector('.dh')!.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; });
/** Wait n animation frames in the page. */
const frames = (page: Page, n: number) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r(null) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

describe('hero snow (browser)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it('starts after the page has loaded: one hidden canvas, first in the panel, that fades in', async () => {
    // Records, at the load event, whether the canvas already exists.
    const atLoad = `addEventListener('load', () => { window.__snowAtLoad = !!document.querySelector('.dh-snow'); });`;
    const page = await openSite(browser, '', { ...SNOWY, width: 1440, initScript: atLoad });
    await running(page);
    expect(await page.evaluate(() => (window as unknown as { __snowAtLoad: boolean }).__snowAtLoad)).toBe(false);
    const c = await page.evaluate(() => {
      const panel = document.querySelector('.dh')!, canvas = document.querySelector<HTMLCanvasElement>('.dh-snow')!;
      const cs = getComputedStyle(canvas);
      return { count: document.querySelectorAll('canvas.dh-snow').length, first: panel.firstElementChild === canvas, hidden: canvas.getAttribute('aria-hidden'),
        events: cs.pointerEvents, position: cs.position, opacity: Number(cs.opacity), transition: cs.transitionDuration, clip: getComputedStyle(panel).overflow };
    });
    expect(c).toMatchObject({ count: 1, first: true, hidden: 'true', events: 'none', position: 'absolute', transition: '1.5s', clip: 'hidden' });
    expect(c.opacity).toBeLessThan(1);
    await expect.poll(() => page.evaluate(() => Number(getComputedStyle(document.querySelector('.dh-snow')!).opacity)), { timeout: 4000 }).toBe(1);
    await page.context().close();
  });

  it('sits behind the title, the copy, the cards and the pause button', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440 });
    await running(page);
    const top = await page.evaluate(() => {
      const at = (el: Element) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)!; };
      const sel = ['.dh-pause', '.dh-viewer .dh-back', '.dh-week.is-on .dh-face'];
      return { canvasHit: sel.map((s) => at(document.querySelector(s)!).closest('canvas')), pause: at(document.querySelector('.dh-pause')!).closest('.dh-pause') !== null,
        // Painted order: the canvas comes before the frame, and neither sets a z-index.
        order: document.querySelector('.dh-snow')!.compareDocumentPosition(document.querySelector('.dh-frame')!) & Node.DOCUMENT_POSITION_FOLLOWING,
        z: getComputedStyle(document.querySelector('.dh-snow')!).zIndex };
    });
    expect(top.canvasHit).toEqual([null, null, null]);
    expect(top.pause).toBe(true);
    expect(top.order).toBeTruthy();
    expect(top.z).toBe('auto');
    await page.context().close();
  });

  it('about 90 dots on a 1240px panel and 36 under 560px; radius 0.5-4px, opacity 0.25-0.85', async () => {
    for (const [width, n] of [[1440, 90], [390, 36], [320, 36]] as const) {
      const page = await openSite(browser, '', { ...SNOWY, width });
      await running(page);
      const d = await dots(page);
      expect(d.length, `${width}px`).toBe(n);
      expect(d.every((p) => p.r >= 0.5 && p.r <= 4 && p.alpha >= 0.25 && p.alpha <= 0.85), `${width}px`).toBe(true);
      await page.context().close();
    }
  });

  it('falls slowly: about 15 to 35 seconds for the panel\'s height', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440 });
    await running(page);
    const a = await dots(page);
    await page.waitForTimeout(1000);
    const b = await dots(page);
    const h = (await panelBox(page)).height;
    // Dots that didn't wrap around: each fell between h/35 and h/15 a second (with some slack for timing).
    const fell = a.map((p, i) => b[i].y - p.y).filter((dy) => dy > 0 && dy < h / 2);
    expect(fell.length).toBeGreaterThan(80);
    for (const dy of fell) { expect(dy).toBeGreaterThan(h / 35 * 0.7); expect(dy).toBeLessThan(h / 15 * 1.4); }
    await page.context().close();
  });

  it('caps the canvas at twice the panel\'s size on high-density screens', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440, deviceScaleFactor: 3 });
    await running(page);
    expect(await page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('.dh-snow')!; return [c.width, c.height]; })).toEqual([2480, 1200]);
    await page.context().close();
  });

  it('keeps its dots when the window is resized, and moves them with the panel', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440 });
    await running(page);
    await page.evaluate(() => { (window as unknown as { __first: unknown }).__first = (document.querySelector('.dh-snow') as unknown as { dots: Dot[] }).dots[0]; });
    const before = (await dots(page))[0];
    await page.setViewportSize({ width: 1024, height: 900 });
    await frames(page, 3);
    const same = await page.evaluate(() => {
      const d = (document.querySelector('.dh-snow') as unknown as { dots: Dot[] }).dots;
      return { kept: d.includes((window as unknown as { __first: Dot }).__first), n: d.length, canvas: document.querySelectorAll('canvas.dh-snow').length };
    });
    expect(same.kept).toBe(true);
    expect(same.canvas).toBe(1);
    const after = (await dots(page))[0];
    expect(after.r).toBe(before.r);
    expect(after.x).toBeLessThan(before.x + 5); // scaled with the narrower panel, not jumped
    await page.context().close();
  });

  it('moving the mouse over the panel pushes nearby dots the way it moves; they glide, slow down and never shoot off', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440 });
    await running(page);
    const p = await panelBox(page);
    for (const dir of [1, -1]) {
      const y = p.top + p.height * 0.45;
      const [x0, x1] = dir > 0 ? [p.left + 60, p.left + p.width - 60] : [p.left + p.width - 60, p.left + 60];
      await page.mouse.move(x0, y);
      await page.mouse.move(x1, y, { steps: 40 });
      const d = await dots(page);
      const pushed = d.filter((q) => q.vx !== 0 || q.vy !== 0);
      expect(pushed.length, `direction ${dir}`).toBeGreaterThan(3);
      // Along the pointer's way (with a little outward spread), never against it.
      for (const q of pushed) expect(Math.sign(q.vx), `direction ${dir}`).toBe(dir);
      // Only dots near the pointer's path (120px, plus how far they fell during the sweep).
      for (const q of d) if (Math.abs(q.y - (y - p.top)) > 160) expect(Math.hypot(q.vx, q.vy)).toBe(0);
      // Capped.
      expect(Math.max(...d.map((q) => Math.hypot(q.vx, q.vy)))).toBeLessThanOrEqual(260 + 1e-6);
      // Gone within about a second: falling normally again.
      await page.waitForTimeout(1500);
      expect(Math.max(...(await dots(page)).map((q) => Math.hypot(q.vx, q.vy))), `direction ${dir}`).toBeLessThan(3);
    }
    await page.context().close();
  });

  it('a finger dragged across the panel pushes them too, and the page still scrolls', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 390, height: 844, hasTouch: true, isMobile: true });
    await running(page);
    const p = await panelBox(page);
    const cdp = await page.context().newCDPSession(page);
    const y = p.top + p.height * 0.3;
    const touch = (type: string, x: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', p.left + 20);
    for (let k = 1; k <= 20; k++) await touch('touchMove', p.left + 20 + k * (p.width - 40) / 20);
    const pushed = (await dots(page)).filter((q) => q.vx !== 0 || q.vy !== 0);
    await touch('touchEnd', 0);
    expect(pushed.length).toBeGreaterThan(0);
    for (const q of pushed) expect(q.vx).toBeGreaterThan(0);
    // The listeners are passive: none can stop the page from scrolling.
    const passive = await page.evaluate(() => {
      const e = new TouchEvent('touchmove', { cancelable: true, bubbles: true, touches: [] });
      document.querySelector('.dh')!.dispatchEvent(e);
      return !e.defaultPrevented;
    });
    expect(passive).toBe(true);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await page.context().close();
  });

  it('cards stay hoverable and clickable, and the pause button works, with the snow running', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440 });
    await running(page);
    // Hover: card 2 lifts (the hero's own behaviour).
    const pt = await page.evaluate(() => {
      const svg = document.querySelector<SVGElement>('svg.dh-scene[role]')!, sel = Number(svg.dataset.selected);
      const left = 3 * 36 + (2 >= sel ? 40 : 0);
      const q = new DOMPoint(left + 226, 150).matrixTransform((svg.querySelector('.dh-row') as SVGGraphicsElement).getScreenCTM()!);
      return { x: q.x, y: q.y };
    });
    await page.mouse.move(pt.x, pt.y);
    await page.waitForFunction(() => document.querySelector<SVGElement>('svg.dh-scene[role]')!.dataset.selected === '2');
    // Click: the viewer opens its week.
    const href = await page.locator('.dh-viewer').getAttribute('href');
    await Promise.all([page.waitForURL((u) => u.pathname + u.search === href), page.locator('.dh-viewer').click()]);
    await page.context().close();
  });

  it('the pause button freezes and resumes the snow, with the animation labels', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1024 });
    await running(page);
    const pause = page.locator('.dh-pause');
    expect(await pause.getAttribute('aria-label')).toBe('Pause the animation');
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Play the animation');
    expect(await snowState(page)).toBe('paused');
    expect(await page.locator('.dh').getAttribute('data-slideshow')).toBe('paused');
    const a = await dots(page);
    await page.waitForTimeout(600);
    // Frozen, and the pointer doesn't move them either.
    const p = await panelBox(page);
    await page.mouse.move(p.left + 50, p.top + 200);
    await page.mouse.move(p.left + p.width - 50, p.top + 200, { steps: 20 });
    expect(await dots(page)).toEqual(a);
    expect(await page.locator('.dh-snow').count()).toBe(1); // still shown, just still
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Pause the animation');
    expect(await snowState(page)).toBe('running');
    await page.waitForTimeout(300);
    expect((await dots(page)).some((d, i) => d.y !== a[i].y)).toBe(true);
    await page.context().close();
  });

  it('pauses with the button even when the slideshow has nothing to play', async () => {
    const page = await openSite(browser, '', { hero: heroFixture(1, 3, true), snow: true, reducedMotion: 'no-preference', width: 1024 });
    await running(page);
    const pause = page.locator('.dh-pause');
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Play the animation');
    expect(await snowState(page)).toBe('paused');
    await pause.click();
    expect(await pause.getAttribute('aria-label')).toBe('Pause the animation');
    expect(await snowState(page)).toBe('running');
    await page.context().close();
  });

  it('with reduced motion there is no canvas, also when the setting changes while the page is open', async () => {
    const page = await openSite(browser, '', { ...SNOWY, width: 1440, reducedMotion: 'reduce' });
    await expect.poll(() => snowState(page)).toBe('off');
    expect(await page.locator('canvas').count()).toBe(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await running(page);
    expect(await page.locator('canvas.dh-snow').count()).toBe(1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => page.locator('canvas').count()).toBe(0);
    expect(await snowState(page)).toBe('off');
    await page.context().close();
  });

  it('stops while the tab is hidden or the hero is off screen, and doesn\'t jump on return', async () => {
    const hidden = `Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => !!window.__hidden });`;
    const page = await openSite(browser, '', { ...SNOWY, width: 1440, initScript: hidden });
    await running(page);
    const setHidden = (v: boolean) => page.evaluate((v) => { (window as unknown as { __hidden: boolean }).__hidden = v; document.dispatchEvent(new Event('visibilitychange')); }, v);
    await setHidden(true);
    expect(await snowState(page)).toBe('stopped');
    const a = await dots(page);
    await page.waitForTimeout(1500);
    expect(await dots(page)).toEqual(a);
    await setHidden(false);
    expect(await snowState(page)).toBe('running');
    await frames(page, 2);
    const b = await dots(page);
    const h = (await panelBox(page)).height;
    // 1.5s away would be up to h/10 of a fall; on return each step is at most 1/30s.
    const moved = b.map((d, i) => Math.abs(d.y - a[i].y)).filter((dy) => dy < h / 2);
    expect(Math.max(...moved)).toBeLessThan(h / 15 / 30 * 3 + 1);
    // Off screen: scrolled well past the hero.
    await page.evaluate(() => { document.body.style.minHeight = '5000px'; scrollTo(0, 3000); });
    await expect.poll(() => snowState(page)).toBe('stopped');
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(() => snowState(page)).toBe('running');
    await page.context().close();
  });

  it('moves nothing on the page: no layout shift, and every part of the hero where it was', async () => {
    // The hero's parts, measured once the fonts are in (the rest of the page fills in on its own time).
    const layout = (page: Page) => page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.querySelectorAll('.hero, .dh, .dh-frame, .dh-title, .dh-sub, .dh .stats, .dh-pause, .dh-scene')]
        .map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); });
    });
    // Layout shifts of anything in the hero, from the moment the snow starts.
    const shifts = `window.__shifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries())
      if (document.querySelector('.dh-snow') && e.sources.some((s) => s.node && s.node.closest && s.node.closest('.hero'))) window.__shifts.push(e.value); })
      .observe({ type: 'layout-shift', buffered: true });`;
    for (const width of [1440, 768, 390]) {
      const plain = await openSite(browser, '', { hero: heroFixture(16), width, reducedMotion: 'no-preference', stats: { screenshots: 277, portals: 15, weeks: 19 } });
      const want = await layout(plain);
      await plain.context().close();
      const page = await openSite(browser, '', { ...SNOWY, width, initScript: shifts, stats: { screenshots: 277, portals: 15, weeks: 19 } });
      await running(page);
      await page.waitForTimeout(1700); // the fade
      expect(await layout(page), `${width}px`).toEqual(want);
      expect(await page.evaluate(() => (window as unknown as { __shifts: number[] }).__shifts), `${width}px`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), `${width}px`).toBe(false);
      await page.context().close();
    }
  }, 60_000);

  it('if the snow fails, the hero works as before', async () => {
    const broken = `HTMLCanvasElement.prototype.getContext = () => null;`;
    const page = await openSite(browser, '', { ...SNOWY, width: 1440, initScript: broken });
    await page.waitForTimeout(1500);
    expect(await page.locator('canvas.dh-snow').count()).toBe(0);
    expect(await snowState(page)).toBeNull();
    expect(await page.locator('.dh').getAttribute('data-slideshow')).toBe('running');
    await page.locator('.dh-pause').click();
    expect(await page.locator('.dh').getAttribute('data-slideshow')).toBe('paused');
    await page.context().close();
  });

  it('outside the snow\'s week the page has no canvas and the slideshow labels', async () => {
    const page = await openSite(browser, '', { hero: heroFixture(16), width: 1440, reducedMotion: 'no-preference' });
    await page.waitForTimeout(1200);
    expect(await page.locator('canvas.dh-snow').count()).toBe(0);
    expect(await page.locator('script[src="/snow.js"]').count()).toBe(0);
    expect(await page.locator('.dh-pause').getAttribute('aria-label')).toBe('Pause the weekly slideshow');
    await page.context().close();
  });
});
