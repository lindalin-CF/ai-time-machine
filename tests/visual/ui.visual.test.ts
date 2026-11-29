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

// The homepage hero (public/index.html) with a timeline strip as the Worker renders it (tests/unit/timeline-fixture.ts),
// without its script: the still strip, the latest week locked at the right end. Animations are off so the title and
// subtitle are in their final place. public/hero-align.js runs, so the title's last baseline sits on the frames' bottom
// edge above phone width; phones show the title and sub only. Baselines: tests/visual/__screenshots__ (one per width).
import indexHtml from '../../public/index.html?raw';
import heroAlign from '../../public/hero-align.js?raw';
import { TIMELINE, TIMELINE_DATA } from '../unit/timeline-fixture';
import { timelineHtml } from '../../src/wireframe';

test.each([[390, 844], [1024, 900], [1280, 800]])('Homepage hero at %ipx', async (width, height) => {
  await page.viewport(width, height);
  const hero = indexHtml.match(/<section class="hero"[\s\S]*?<\/section>/)![0]
    // Above 760px public/timeline-hero.js adds the strip from the Worker's <template>; phones keep only the template.
    .replace('<div class="hero-timeline" hidden></div>', width > 760 ? timelineHtml(TIMELINE_DATA) : TIMELINE)
    .replace(/(<dd data-stat="screenshots">)–/, '$1217').replace(/(<dd data-stat="portals">)–/, '$115').replace(/(<dd data-stat="weeks">)–/, '$115');
  // The final frame of the entrance animations, as styles.css shows it with reduced motion.
  const still = '*,*::before,*::after{animation:none!important;transition:none!important}'
    + '.title-line,.hero-sub .w{opacity:1!important;transform:none!important;clip-path:none!important;filter:none!important}.hero-sub .ann{display:none!important}';
  await mount(`<style>${still}</style><div data-testid="hero">${hero}</div>`);
  document.querySelector('main')!.setAttribute('style', 'padding:0;background:var(--cf-bg-page);min-height:100vh');
  await document.fonts.load('400 12px "JetBrains Mono"');
  await document.fonts.ready;
  new Function(heroAlign)();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await expect.element(page.getByTestId('hero')).toMatchScreenshot(`homepage-hero-${width}`);
});
