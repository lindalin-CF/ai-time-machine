import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import 'vitest-visual-diff';

let cachedStyles: string | null = null;
async function mount(html: string) {
  // The homepage's stylesheets, in its order: the self-hosted fonts, then buttons.css (the --brand tokens styles.css reads).
  cachedStyles ??= (await Promise.all(['/fonts/fonts.css', '/buttons.css', '/styles.css'].map((f) => fetch(f).then((r) => r.text())))).join('\n');
  document.head.innerHTML = `<style>${cachedStyles}</style>`;
  await document.fonts.load('600 13.5px Afacad');
  document.body.innerHTML = `
    <main style="padding:24px;background:var(--cf-bg-page);min-height:100vh">
      ${html}
    </main>`;
}

function deviceToggle(testId: string) {
  return `
    <div data-testid="${testId}" class="viewtoggle" role="group" aria-label="Screenshot device">
      <button class="vt-btn active" type="button" data-device="desktop" aria-pressed="true">Desktop</button>
      <button class="vt-btn" type="button" data-device="mobile" aria-pressed="false">Mobile</button>
    </div>`;
}

test('Library and Collection device toggles stay visually consistent', async () => {
  await mount(`
    <div style="position:fixed;left:20px;top:20px">${deviceToggle('library-toggle')}</div>
    <div style="position:fixed;left:20px;top:132px">${deviceToggle('collection-toggle')}</div>
  `);

  await expect(page.getByTestId('collection-toggle')).toMatchVisualDiff(
    page.getByTestId('library-toggle'),
    // The test frame is scaled by 45/56, so the copies sit 112px apart (a whole number of device pixels) and round to
    // the same size; even so, the copies land on different sub-pixel offsets; with light text on the dark
    // selected fill the text edges differ by a few anti-aliased pixels. Those are ignored; any other pixel still counts.
    { a11y: true, pixels: true, pixelOpts: { includeAA: false } },
  );
});

test('Week dropdown selected/focus state uses the site orange palette, not blue', async () => {
  await mount(`
    <div class="weekpick" data-testid="weekbox">
      <label>Week</label>
      <div class="week-menu open">
        <button class="week-menu-btn" type="button" aria-haspopup="listbox" aria-expanded="true"><span>Aug 17, 2026</span></button>
        <div class="week-menu-list" role="listbox">
          <button class="week-option" type="button" role="option" aria-selected="true">Aug 17, 2026</button>
          <button class="week-option" type="button" role="option">Aug 10, 2026</button>
        </div>
      </div>
    </div>
  `);

  const selected = document.querySelector('.week-option[aria-selected="true"]') as HTMLElement;
  const styles = getComputedStyle(selected);
  expect(styles.backgroundColor).not.toBe('rgb(0, 122, 255)');
  expect(styles.backgroundColor).toBe('rgb(196, 76, 28)'); // --brand
});

test('View more manual card keeps edit and share actions visible', async () => {
  await mount(`
    <figure data-testid="manual-card" class="manual-cell filled" style="width:280px">
      <div class="manual-carousel" data-index="0">
        <div class="manual-track" style="transform:translateX(0)">
          <div class="manual-img"><img alt="sample" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='280' height='160'%3E%3Crect width='280' height='160' fill='%23ded4c6'/%3E%3C/svg%3E" /></div>
        </div>
        <span class="manual-chip">desktop</span>
      </div>
      <figcaption>
        <div class="manual-cap-text"><b>Aug 17</b><span>Data control UI</span></div>
        <span class="manual-actions">
          <button type="button" class="manual-edit-btn" aria-label="Edit description">✎</button>
          <button type="button" class="manual-share-btn" aria-label="Copy share link">↗</button>
        </span>
      </figcaption>
    </figure>
  `);

  const edit = document.querySelector('.manual-edit-btn') as HTMLElement;
  const share = document.querySelector('.manual-share-btn') as HTMLElement;
  expect(edit).toBeTruthy();
  expect(share).toBeTruthy();
  expect(getComputedStyle(document.querySelector('.manual-actions') as HTMLElement).flexDirection).toBe('column');
});

test('Mobile top menu keeps Library and Collection on one row', async () => {
  await mount(`
    <header data-testid="topbar" class="topbar" style="width:390px">
      <a class="wordmark" href="/"><span class="wordmark-dot"></span><span class="wordmark-text">Agent Experience Vault</span></a>
      <nav class="topnav">
        <a href="#" class="topnav-link" data-nav="gallery">Library</a>
        <a href="#collection" class="topnav-link" data-nav="collection">Collection</a>
        <a href="#compare" class="topnav-link" data-nav="compare">Compare</a>
      </nav>
    </header>
  `);

  const links = [...document.querySelectorAll('.topnav-link')] as HTMLElement[];
  const y = links.map((l) => Math.round(l.getBoundingClientRect().top));
  expect(new Set(y).size).toBe(1);
});

// The homepage hero (public/index.html) with the card row as the Worker renders it (src/hero.ts heroHtml, through
// tests/unit/hero-fixture.ts), without its script: the first state, card 4 lifted and black, its screenshot in the
// viewer. Transitions are off. Baselines: tests/visual/__screenshots__ (one per width).
import indexHtml from '../../public/index.html?raw';
import { heroFixture } from '../unit/hero-fixture';
import { HERO_SLOT } from '../../src/hero';

test.each([[1440, 900], [1024, 900], [768, 1024], [430, 932], [390, 844], [375, 812], [360, 780], [320, 640]])('Homepage diagonal hero at %ipx', async (width, height) => {
  await page.viewport(width, height);
  // A still stand-in for every week's screenshot, so the baseline doesn't depend on a real capture.
  // Snow off (no Christmas-week label, no public/snow.js), so the baselines are the same all year.
  const row = heroFixture(16, 3, false).replace(/\/img\/shots\/[^"]+/g, '/samples/claude.svg');
  const hero = indexHtml.match(/<section class="hero"[\s\S]*?<\/section>/)![0]
    .replace(HERO_SLOT, row)
    .replace(/(<dd data-stat="screenshots">)–/, '$1277').replace(/(<dd data-stat="portals">)–/, '$115').replace(/(<dd data-stat="weeks">)–/, '$119');
  await mount(`<style>*,*::before,*::after{transition:none!important}</style><div data-testid="hero">${hero}</div>`);
  // The page's own side gaps (styles.css main): the panel is as wide as on the site.
  document.querySelector('main')!.setAttribute('style', 'padding:0 var(--page-gap);background:var(--cf-bg-page);min-height:100vh');
  await document.fonts.load('700 32px Afacad');
  await document.fonts.ready;
  await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  await new Promise((r) => setTimeout(r, 300)); // the SVG <image> has no load promise
  expect(document.querySelector('.dh-snow')).toBeNull();
  await expect.element(page.getByTestId('hero')).toMatchScreenshot(`homepage-diagonal-hero-${width}`);
});
