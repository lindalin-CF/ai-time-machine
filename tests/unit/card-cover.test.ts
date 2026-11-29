import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync, readdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { openSite } from './analytics-page';

// Library card covers (public/app.js card(), public/styles.css "Card covers"): a frosted grey cover with the product's
// official logo at rest, on mouse and trackpad screens; the sharp screenshot on hover or keyboard focus. Touch screens:
// no cover, the screenshot directly.

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url));
const APP_JS = read('public/app.js').toString();
const STYLES = read('public/styles.css').toString();
const INDEX = read('public/index.html').toString();

/** The 15 products on the site. */
const PRODUCTS = ['chatgpt', 'claude', 'gemini', 'perplexity', 'copilot', 'mistral', 'grok', 'deepseek', 'meta-ai', 'manus', 'poe', 'qwen', 'kimi', 'pi', 'muse'];
/** Below 256px: no larger transparent official file was found (copilot.microsoft.com's own 240px icon). */
const SMALL_OK: Record<string, number> = { copilot: 240 };

const pngSize = (buf: Buffer) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) });
/** An 8x5 greyscale PNG of one shade. */
function solidPng(v: number): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(5, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.concat(Array.from({ length: 5 }, () => Buffer.from([0, ...Array(8).fill(v)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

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
        // The tile is always white: a logo that follows the system theme draws white on white in dark mode (iPhone).
        expect(buf.toString(), file).not.toMatch(/prefers-color-scheme|currentColor|light-dark\(/i);
      } else {
        const { width, height } = pngSize(buf);
        expect(Math.min(width, height), file).toBeGreaterThanOrEqual(SMALL_OK[slug] ?? 256);
      }
    }
  });

  it('shared cover tokens: --cover-bg one step darker than the ink fill, the glass gradient, one texture layer at .7', () => {
    expect(STYLES).toContain('--cover-bg:#1f1f20;');
    expect(STYLES).toContain('--cover-glass-from:rgba(31,31,32,.55);');
    expect(STYLES).toContain('--cover-glass-to:rgba(31,31,32,.78);');
    expect(STYLES).toContain('--cover-texture-opacity:.7;');
    expect(STYLES).not.toMatch(/--cover-\w+:var\(--ink-fill/); // separate from the ink fill, so chips and toggles keep #29292a
    expect(STYLES).toMatch(/\.shot\.cover\{background:var\(--cover-bg\)/);
    const glass = STYLES.match(/\.cover-glass\{[^}]*\}/)![0];
    expect(glass).toContain('background:linear-gradient(180deg,var(--cover-glass-from),var(--cover-glass-to))');
    expect(glass).toContain('box-shadow:inset 0 1px 0 rgba(255,255,255,.09),inset 0 0 0 1px rgba(255,255,255,.03)');
    // Texture: ribs sized by --cover-rib and a vignette, light pools (::before), grain (::after), all at one opacity.
    expect(STYLES).toContain('--cover-rib:4px;');
    const tex = STYLES.match(/\.cover-texture\{[^}]*\}/)![0];
    expect(tex).toContain('opacity:var(--cover-texture-opacity)');
    expect(tex).toContain('repeating-linear-gradient(90deg,rgba(0,0,0,.26) 0px,rgba(255,255,255,.07) calc(var(--cover-rib) / 3),rgba(255,255,255,.02) calc(var(--cover-rib) * 2 / 3),rgba(0,0,0,.20) var(--cover-rib))');
    expect(tex).toContain('radial-gradient(140% 120% at 50% 45%,rgba(0,0,0,0) 60%,rgba(0,0,0,.28) 100%)');
    const pools = STYLES.match(/\.cover-texture::before\{[^}]*\}/)![0];
    expect(pools).toContain('left:-35%;top:-75%;width:130%;height:130%');
    expect(pools).toContain('transform:rotate(-10deg);filter:blur(18px)');
    expect(pools.match(/radial-gradient\(/g)).toHaveLength(4);
    const grain = STYLES.match(/\.cover-texture::after\{[^}]*\}/)![0];
    expect(grain).toContain('opacity:.35;mix-blend-mode:overlay');
    expect(grain).toMatch(/feTurbulence type='fractalNoise' baseFrequency='\.95' numOctaves='3'/);
    expect(grain).toContain('160px 160px');
    expect(STYLES).toMatch(/filter:grayscale\(1\) contrast\(\.85\) brightness\(\.2\) blur\(18px\);opacity:\.5/);
    // A light UI is inverted before greyscale and blur.
    expect(STYLES).toContain('.cover.cover-light .cover-frost{filter:invert(1) grayscale(1) contrast(.85) brightness(.2) blur(18px)}');
    // No image assets: every url() in the cover CSS is an inline data: URI.
    const block = STYLES.slice(STYLES.indexOf('/* Card covers'), STYLES.indexOf('.cover-logo{'));
    for (const u of block.match(/url\(([^)]*)\)/g) ?? []) expect(u).toMatch(/^url\("data:|^url\(%23/);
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
    expect(await shot.locator('.cover-logo img').getAttribute('alt')).toBe('ChatGPT by Co logo'); // the fixture's company
    expect(await shot.getAttribute('style')).toBeNull(); // no --portal-brand on the cover
    expect(await shot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(31, 31, 32)'); // --cover-bg
    expect(await opacity(page, '.cover-texture')).toBe('0.7');
    // The ink fill is unchanged: the selected chip stays #29292a.
    expect(await page.locator('.chip[aria-pressed="true"]').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(41, 41, 42)');
    // Visible text on the cover: nothing but the (hidden) week label. No UI toggle anywhere.
    expect(await shot.locator('.cover-toggle, button').count()).toBe(0);
    expect(await shot.evaluate((el) => [...el.querySelectorAll('.cover-logo, .cover-glass, .cover-texture')].map((n) => n.textContent!.trim()).join(''))).toBe('');
    await page.context().close();
  });

  it('a light UI from the analysis is marked .cover-light and its frost inverted; a dark one is not', async () => {
    const page = await openSite(browser, '', { metrics: { 'chatgpt@2026-09-28': { colorScheme: 'light' }, 'claude@2026-09-28': { colorScheme: 'dark' } } });
    await ready(page);
    const covers = page.locator('#grid .card .cover');
    expect(await covers.nth(0).getAttribute('class')).toContain('cover-light');
    expect(await covers.nth(0).locator('.cover-frost').evaluate((el) => getComputedStyle(el).filter)).toMatch(/^invert\(1\) grayscale\(1\)/);
    expect(await covers.nth(1).getAttribute('class')).toContain('cover-dark');
    expect(await covers.nth(1).locator('.cover-frost').evaluate((el) => getComputedStyle(el).filter)).toMatch(/^grayscale\(1\)/);
    await page.context().close();
  });

  it('without a sampled colour scheme, the thumbnail\'s average luminance decides', async () => {
    const light = await openSite(browser, '', { shotPng: solidPng(250) });
    await light.locator('#grid .card .cover.cover-light').first().waitFor();
    await light.context().close();
    const dark = await openSite(browser, '', { shotPng: solidPng(20) });
    await dark.locator('#grid .card .cover.cover-dark').first().waitFor();
    expect(await dark.locator('#grid .card .cover.cover-light').count()).toBe(0);
    await dark.context().close();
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
    expect(await opacity(page, '.cover-glass')).toBe('0');
    expect(await opacity(page, '.cover-texture')).toBe('0'); // ribs, pools and grain go together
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

  for (const [label, opts] of [
    ['phone (390)', { width: 390, height: 844, hasTouch: true, isMobile: true }],
    ['tablet (iPad, 820)', { width: 820, height: 1180, hasTouch: true, isMobile: true }],
  ] as const) {
    it(`touch screens, ${label}: no cover, the sharp screenshot and "Week of" label directly; a tap opens the product page`, async () => {
      const page = await openSite(browser, '', opts);
      await ready(page);
      const card = page.locator('#grid .card').first();
      expect(await card.locator('.cover-toggle').count()).toBe(0);
      for (const sel of ['.cover-frost', '.cover-glass', '.cover-texture', '.cover-logo']) {
        expect(await card.locator(sel).evaluate((el) => getComputedStyle(el).display), sel).toBe('none');
      }
      expect(await opacity(page, '.cover-ui')).toBe('1');
      expect(await opacity(page, '.cover-week')).toBe('1');
      expect(await card.locator('.cover-week').isVisible()).toBe(true);
      // The label sits bottom-left, clear of a status badge (Sample, Capture failed) in the top-left corner.
      const [week, cover] = [(await card.locator('.cover-week').boundingBox())!, (await card.locator('.cover').boundingBox())!];
      expect(cover.y + cover.height - (week.y + week.height)).toBeLessThanOrEqual(16); // 12px plus the cover's 1px border
      expect(week.y).toBeGreaterThan(cover.y + cover.height / 2);
      expect(Math.round(week.x - cover.x)).toBe(12);
      expect(await card.locator('.cover-ui img').isVisible()).toBe(true);
      // The screenshot is under the whole-card link, and a tap there navigates.
      await card.locator('.cover').scrollIntoViewIfNeeded();
      const box = (await card.locator('.cover').boundingBox())!;
      for (const [x, y] of [[box.x + box.width / 2, box.y + box.height / 2], [box.x + 20, box.y + box.height - 10]]) {
        expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('a')?.getAttribute('href') ?? null, [x, y])).toBe('/portals/chatgpt');
      }
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForURL((u) => u.pathname === '/portals/chatgpt');
      await page.context().close();
    });
  }
});
