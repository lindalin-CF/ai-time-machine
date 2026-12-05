import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { openSite } from './analytics-page';

// The product name on each Library card (.portal-site in public/app.js card()) links to the product's own site in a new
// tab, with a small ↗ after it. It sits above the whole-card link (.card-link), which still opens the portal page from
// anywhere else on the card. There is no separate "Visit" button.

const STYLES = readFileSync(new URL('../../public/styles.css', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../../public/app.js', import.meta.url), 'utf8');
const SITE = '<!doctype html><title>Product</title><h1 id="site">Product site</h1>';
const PORTAL_PAGE = '<!doctype html><title>ChatGPT</title><h1 id="portal">ChatGPT portal page</h1>';

async function openGallery(browser: Browser, o: { width?: number; height?: number; hasTouch?: boolean; isMobile?: boolean } = {}): Promise<Page> {
  const page = await openSite(browser, '', { width: o.width ?? 1280, height: o.height, hasTouch: o.hasTouch, isMobile: o.isMobile,
    pages: { '/portals/chatgpt': PORTAL_PAGE, '/ext/chatgpt': SITE, '/ext/claude': SITE } });
  await page.route('**/api/captures*', async (route) => {
    const week = new URL(route.request().url()).searchParams.get('week') || '2026-09-28';
    await route.fulfill({ json: { week, label: `Week of ${week}`, captures: [['chatgpt', 'ChatGPT', 'OpenAI'], ['claude', 'Claude', 'Anthropic']].map(([slug, portal, company]) => ({
      id: slug, slug, portal, company, url: `https://site.test/ext/${slug}`, brand: '#888888', week,
      image: `/img/shots/${week}/${slug}.png?v=1`, imageMobile: `/img/shots/${week}/${slug}.mobile.png?v=1`, hasMobile: true,
      width: 1280, height: 800, mobileWidth: 780, mobileHeight: 1688,
      palette: ['#111111', '#222222'], analysis: 'Text.', analysisBy: 'pending', status: 'ok', capturedAt: `${week}T09:00:00Z`, metrics: null,
    })) } });
  });
  await page.reload();
  await page.locator('#grid .card .portal-site').first().waitFor();
  return page;
}

describe('Library card product-name link (browser)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it('no Visit button, no dash before the Design analysis label', async () => {
    expect(APP).not.toContain('class="visit"');
    expect(APP).not.toContain('Visit &#8599;');
    expect(STYLES).not.toMatch(/\.visit[{:,\s]/);
    expect(STYLES).not.toContain('.analysis-label::before');
    const page = await openGallery(browser);
    expect(await page.locator('#grid .card .visit').count()).toBe(0);
    expect(await page.locator('#grid .card .analysis-label').first().evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
  });

  it('the name links to the product site in a new tab with an accessible name, a hidden ↗, and is not nested in another link', async () => {
    const page = await openGallery(browser);
    const links = await page.locator('#grid .card .portal-site').evaluateAll((els) => els.map((a) => ({
      href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'), label: a.getAttribute('aria-label'),
      text: a.textContent, arrowHidden: a.querySelector('.ext')!.getAttribute('aria-hidden'), nested: !!a.parentElement!.closest('a'),
      hasLinkInside: !!a.querySelector('a'),
    })));
    expect(links).toEqual([
      { href: 'https://site.test/ext/chatgpt', target: '_blank', rel: 'noopener', label: 'Visit ChatGPT website, opens in a new tab', text: 'ChatGPT↗', arrowHidden: 'true', nested: false, hasLinkInside: false },
      { href: 'https://site.test/ext/claude', target: '_blank', rel: 'noopener', label: 'Visit Claude website, opens in a new tab', text: 'Claude↗', arrowHidden: 'true', nested: false, hasLinkInside: false },
    ]);
    // The whole-card link is its own anchor to the portal page, named by product and company, and contains no other link.
    expect(await page.locator('#grid .card .card-link').evaluateAll((els) => els.map((a) => [a.getAttribute('href'), a.textContent, a.querySelectorAll('a').length])))
      .toEqual([['/portals/chatgpt', 'ChatGPT by OpenAI', 0], ['/portals/claude', 'Claude by Anthropic', 0]]);
  });

  it('arrow is faint at rest; hover underlines the name and strengthens the arrow; keyboard focus does too', async () => {
    const page = await openGallery(browser);
    const link = page.locator('#grid .card .portal-site').first();
    const look = () => link.evaluate((a) => ({ underline: getComputedStyle(a).textDecorationLine, arrow: getComputedStyle(a.querySelector('.ext')!).opacity }));
    expect(await look()).toEqual({ underline: 'none', arrow: '0.55' });
    await link.hover();
    await page.waitForTimeout(250);
    expect(await look()).toEqual({ underline: 'underline', arrow: '1' });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    await page.locator('#grid .card .card-link').first().focus();
    await page.keyboard.press('Tab'); // keyboard focus, so :focus-visible applies
    expect(await link.evaluate((a) => a === document.activeElement)).toBe(true);
    await page.waitForTimeout(250);
    expect(await look()).toEqual({ underline: 'underline', arrow: '1' });
  });

  it('the name sits above the whole-card link: clicking it opens the site in a new tab and leaves the gallery', async () => {
    const page = await openGallery(browser);
    const link = page.locator('#grid .card .portal-site').first();
    await link.scrollIntoViewIfNeeded();
    const box = (await link.boundingBox())!;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)!.closest('a')!.className, [box.x + box.width / 2, box.y + box.height / 2])).toBe('portal-site');
    const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
    await tab.waitForURL('https://site.test/ext/chatgpt');
    expect(page.url()).toBe('https://site.test/');
  });

  it('clicking elsewhere on the card (the analysis text) still opens the portal page', async () => {
    const page = await openGallery(browser);
    // The whole-card link covers the label, so click where the label is rather than on the element.
    const label = page.locator('#grid .card .analysis-label').first();
    await label.scrollIntoViewIfNeeded();
    const b = (await label.boundingBox())!;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)!.closest('a')?.className, [b.x + 10, b.y + b.height / 2])).toBe('card-link');
    await page.mouse.click(b.x + 10, b.y + b.height / 2);
    await page.waitForURL('https://site.test/portals/chatgpt');
    expect(await page.locator('#portal').textContent()).toBe('ChatGPT portal page');
  });

  it('on a phone (390, touch): tapping the name opens the site; tapping the screenshot opens the portal page', async () => {
    const opts = { width: 390, height: 844, hasTouch: true, isMobile: true };
    let page = await openGallery(browser, opts);
    const name = page.locator('#grid .card .portal-site').first();
    await name.scrollIntoViewIfNeeded();
    const n = (await name.boundingBox())!;
    const [tab] = await Promise.all([page.context().waitForEvent('page'), page.touchscreen.tap(n.x + n.width / 2, n.y + n.height / 2)]);
    await tab.waitForURL('https://site.test/ext/chatgpt');
    expect(page.url()).toBe('https://site.test/');
    await page.context().close();

    page = await openGallery(browser, opts);
    const shot = page.locator('#grid .card .shot').first();
    await shot.scrollIntoViewIfNeeded();
    const b = (await shot.boundingBox())!;
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForURL('https://site.test/portals/chatgpt');
    expect(page.context().pages()).toHaveLength(1);
    await page.context().close();
  });
});
