import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync, readdirSync } from 'node:fs';
import { openSite } from './analytics-page';

// Library card covers (public/app.js card(), public/styles.css "Card covers"): a frosted grey cover with the product's
// official logo at rest; the sharp screenshot on hover, keyboard focus or the touch UI toggle.

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url));
const APP_JS = read('public/app.js').toString();
const STYLES = read('public/styles.css').toString();
const INDEX = read('public/index.html').toString();

/** The 15 products on the site. */
const PRODUCTS = ['chatgpt', 'claude', 'gemini', 'perplexity', 'copilot', 'mistral', 'grok', 'deepseek', 'meta-ai', 'manus', 'poe', 'qwen', 'kimi', 'pi', 'muse'];
/** Below 256px: no larger transparent official file was found (copilot.microsoft.com's own 240px icon). */
const SMALL_OK: Record<string, number> = { copilot: 240 };

const pngSize = (buf: Buffer) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) });

describe('card cover assets and tokens', () => {
  it('every product has a high-resolution logo in public/logos, listed in LOGOS', () => {
    const files = readdirSync(new URL('../../public/logos/', import.meta.url));
    const map = Object.fromEntries([...APP_JS.match(/const LOGOS = \{([\s\S]*?)\};/)![1].matchAll(/"?([\w-]+)"?: "([\w.-]+)"/g)].map((m) => [m[1], m[2]]));
    for (const slug of PRODUCTS) {
      const file = map[slug];
      expect(file, slug).toBeTruthy();
      expect(files, slug).toContain(file);
      const buf = read(`public/logos/${file}`);
      if (file.endsWith('.svg')) {
        expect(buf.toString(), file).toMatch(/<svg[\s>]/);
        expect(buf.toString(), file).not.toMatch(/<script|\son\w+=/i);
      } else {
        const { width, height } = pngSize(buf);
        expect(Math.min(width, height), file).toBeGreaterThanOrEqual(SMALL_OK[slug] ?? 256);
      }
    }
  });

  it('the cover base is --cover-grey (the ink fill) under a grainy glass layer', () => {
    expect(STYLES).toContain('--cover-grey:var(--ink-fill);');
    expect(STYLES).toMatch(/\.shot\.cover\{background:var\(--cover-grey\)/);
    expect(STYLES).toContain('radial-gradient(120% 70% at 30% -10%,rgba(255,255,255,.30),rgba(255,255,255,.10) 45%,rgba(255,255,255,0) 70%)');
    expect(STYLES).toContain('linear-gradient(172deg,rgba(255,255,255,.06) 0%,rgba(0,0,0,0) 40%,rgba(0,0,0,.30) 100%)');
    expect(STYLES).toContain('box-shadow:inset 0 1px 0 rgba(255,255,255,.08)');
    expect(STYLES).toMatch(/filter:grayscale\(1\) contrast\(\.85\) brightness\(1\.1\) blur\(18px\);opacity:\.5/);
    // Grain: CSS only, an inline SVG noise tile on the glass's ::after.
    const grain = STYLES.match(/\.cover-glass::after\{[^}]*\}/)![0];
    expect(grain).toContain('opacity:.22;mix-blend-mode:overlay');
    expect(grain).toMatch(/feTurbulence type='fractalNoise' baseFrequency='\.95' numOctaves='3'/);
    expect(grain).toContain('160px 160px');
  });

  it('the frost is a 64px Image Transformations thumbnail of the desktop screenshot', () => {
    expect(APP_JS).toContain('thumbUrl(c.image, 64)');
  });

  it('the footer carries the trademark line', () => {
    const footer = INDEX.match(/<footer class="sitefoot">[\s\S]*?<\/footer>/)![0];
    expect(footer).toContain('Product names and logos are trademarks of their respective owners. AI Interface Library is not affiliated with or endorsed by them.');
  });
});

describe('card cover (browser)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });

  const opacity = (page: Page, sel: string) => page.locator(`#grid .card >> nth=0 >> ${sel}`).first().evaluate((el) => getComputedStyle(el).opacity);
  const ready = async (page: Page) => { await page.locator('#grid .card .cover').first().waitFor(); };

  it('at rest: grey cover with the logo, no name or brand colour; the sharp screenshot stays in the DOM', async () => {
    const page = await openSite(browser, '');
    await ready(page);
    const shot = page.locator('#grid .card').first().locator('.cover');
    const img = shot.locator('.cover-ui img');
    expect(await img.getAttribute('alt')).toBe('ChatGPT UI screenshot, desktop, week of September 28, 2026');
    expect(await img.getAttribute('loading')).toBe('lazy');
    expect(await opacity(page, '.cover-ui')).toBe('0');
    expect(await opacity(page, '.cover-week')).toBe('0');
    expect(await opacity(page, '.cover-logo')).toBe('1');
    expect(await shot.locator('.cover-logo img').getAttribute('src')).toBe('/logos/chatgpt.svg');
    expect(await shot.getAttribute('style')).toBeNull(); // no --portal-brand on the cover
    expect(await shot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(41, 41, 42)');
    // Visible text on the cover: nothing but the (hidden) week label and, on touch screens only, the UI toggle.
    expect(await shot.locator('.cover-toggle').isVisible()).toBe(false);
    expect(await shot.evaluate((el) => [...el.querySelectorAll('.cover-logo, .cover-glass')].map((n) => n.textContent!.trim()).join(''))).toBe('');
    await page.context().close();
  });

  it('hover crossfades to the screenshot and the week label, without moving the layout', async () => {
    const page = await openSite(browser, '');
    await ready(page);
    const card = page.locator('#grid .card').first();
    const before = await card.boundingBox();
    expect(await card.locator('.cover-ui').evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0.25s');
    await card.hover();
    await page.waitForTimeout(400);
    expect(await opacity(page, '.cover-ui')).toBe('1');
    expect(await opacity(page, '.cover-week')).toBe('1');
    expect(await opacity(page, '.cover-logo')).toBe('0');
    expect(await opacity(page, '.cover-frost')).toBe('0');
    expect(await opacity(page, '.cover-glass')).toBe('0'); // the grain is its ::after, so it goes with it
    expect(await card.locator('.cover-week').textContent()).toBe('Week of Sep 28, 2026');
    const after = await card.boundingBox();
    expect(after!.height).toBe(before!.height);
    await page.context().close();
  });

  it('keyboard focus in the card reveals the screenshot too', async () => {
    const page = await openSite(browser, '');
    await ready(page);
    await page.locator('#grid .card .card-link').first().focus();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); // focus-visible needs keyboard focus
    await page.waitForTimeout(400);
    expect(await opacity(page, '.cover-ui')).toBe('1');
    await page.context().close();
  });

  it('reduced motion swaps instantly', async () => {
    const page = await openSite(browser, '', { reducedMotion: 'reduce' });
    await ready(page);
    expect(await page.locator('#grid .card .cover-ui').first().evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
    await page.context().close();
  });

  it('touch screens: a UI toggle swaps the cover; the rest of the card still opens the product page', async () => {
    const page = await openSite(browser, '', { width: 390, height: 844, hasTouch: true, isMobile: true });
    await ready(page);
    const card = page.locator('#grid .card').first();
    const toggle = card.locator('.cover-toggle');
    expect(await toggle.isVisible()).toBe(true);
    expect(await toggle.getAttribute('aria-label')).toBe('Show ChatGPT UI');
    await toggle.tap();
    await page.waitForTimeout(400);
    expect(await toggle.getAttribute('aria-pressed')).toBe('true');
    expect(await opacity(page, '.cover-ui')).toBe('1');
    expect(new URL(page.url()).pathname).toBe('/');
    // The cover itself is under the whole-card link.
    await card.locator('.cover').scrollIntoViewIfNeeded();
    const box = (await card.locator('.cover').boundingBox())!;
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') ?? null, [box.x + box.width / 2, box.y + box.height - 10]);
    expect(hit).toBe('/portals/chatgpt');
    await page.context().close();
  });
});
