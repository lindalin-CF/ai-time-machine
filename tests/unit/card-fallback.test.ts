import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { openSite } from './analytics-page';

// Library cards with and without a screenshot (public/app.js card(), styles.css .cover / .no-shot): touch screens show
// the screenshot directly; a card with no screenshot, or one that fails to load, keeps its dark cover with the logo at
// tile size (44px on a 68px tile) on every device. The logo never grows to fill the card.

const PORTALS = [
  { slug: 'chatgpt', name: 'ChatGPT', brand: '#10a37f' },
  { slug: 'claude', name: 'Claude', brand: '#d97757' },
  { slug: 'gemini', name: 'Gemini', brand: '#4285f4' },
];
const OPTS = { portals: PORTALS, shotShaped: true, noImage: ['gemini'], statuses: { 'gemini@2026-09-28': 'error' }, brokenImages: ['claude'] };

/** Each card: whether its cover (glass + logo) shows, the logo's size, whether a screenshot shows, and its note. */
const cards = (page: Page) => page.evaluate(() => [...document.querySelectorAll('#grid .card')].map((card) => {
  const shown = (el: Element | null) => !!el && el.checkVisibility({ opacityProperty: true });
  const logo = card.querySelector('.cover-logo img')!.getBoundingClientRect(), box = card.querySelector('.shot')!.getBoundingClientRect();
  const shot = card.querySelector('.cover-ui img') as HTMLImageElement | null;
  return {
    name: card.querySelector('.portal-name')!.textContent!.replace('↗', '').trim(),
    cover: shown(card.querySelector('.cover-glass')) && shown(card.querySelector('.cover-logo')),
    logo: shown(card.querySelector('.cover-logo')) ? [Math.round(logo.width), Math.round(logo.height)] : null,
    logoCentred: Math.abs(logo.left + logo.width / 2 - (box.left + box.width / 2)) < 1 && Math.abs(logo.top + logo.height / 2 - (box.top + box.height / 2)) < 1,
    screenshot: !!shot && shot.complete && shot.naturalWidth > 0 && shown(card.querySelector('.cover-ui')),
    note: card.querySelector('.shot-missing')?.textContent ?? null,
  };
}));

describe('card thumbnails and their fallback (browser)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it.each([[360, 740], [390, 844], [430, 932]])('at %ipx (touch) shows each screenshot, and the logo cover only where there is none', async (width, height) => {
    const page = await openSite(browser, '', { ...OPTS, width, height, hasTouch: true, isMobile: true });
    await expect.poll(async () => (await cards(page)).map((c) => c.note)).toEqual([null, 'Screenshot unavailable', 'No screenshot yet']);
    const [ok, broken, none] = await cards(page);
    expect(ok).toMatchObject({ name: 'ChatGPT', cover: false, logo: null, screenshot: true });
    for (const c of [broken, none]) expect(c).toMatchObject({ cover: true, logo: [44, 44], logoCentred: true, screenshot: false });
    await page.context().close();
  });

  it('at 1280px (mouse) shows the logo cover at tile size on every card, and keeps it on hover where there is no screenshot', async () => {
    const page = await openSite(browser, '', { ...OPTS, width: 1280, height: 900 });
    await expect.poll(async () => (await cards(page)).map((c) => c.note)).toEqual([null, 'Screenshot unavailable', 'No screenshot yet']);
    for (const c of await cards(page)) expect(c).toMatchObject({ cover: true, logo: [44, 44], logoCentred: true });
    // Each card in the middle of the screen, clear of the sticky filter bar, then the pointer on it.
    const hover = async (n: number) => {
      await page.evaluate((n) => document.querySelectorAll('#grid .card .shot')[n].scrollIntoView({ block: 'center' }), n);
      const b = (await page.locator('#grid .card .shot').nth(n).boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    };
    await hover(0);
    await expect.poll(async () => (await cards(page))[0].screenshot).toBe(true);
    await hover(2);
    await page.waitForTimeout(400);
    expect((await cards(page))[2]).toMatchObject({ cover: true, logo: [44, 44], screenshot: false });
    await page.context().close();
  });

  it('on the Mobile view, a product with no mobile capture keeps its logo cover on touch screens', async () => {
    const page = await openSite(browser, '', { ...OPTS, width: 390, height: 844, hasTouch: true, isMobile: true });
    await page.waitForSelector('#grid .card');
    await page.locator('.viewtoggle [data-device="mobile"], [data-device="mobile"]').first().click();
    await expect.poll(async () => (await cards(page)).find((c) => c.name === 'Gemini')?.note).toBe('No mobile capture yet');
    expect((await cards(page)).find((c) => c.name === 'Gemini')).toMatchObject({ cover: true, logo: [44, 44], screenshot: false });
    await page.context().close();
  });
});
