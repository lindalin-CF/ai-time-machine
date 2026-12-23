import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SNOW_SEASON, SNOW_SCRIPT, snowOn, taipeiDate } from '../../src/snow';
import { heroHtml, PAUSE_LABELS } from '../../src/hero';
import { handleHomepage, withSnow } from '../../src/homepage';
import { heroData } from './hero-fixture';
import { makeEnv } from './fake-env';

// Christmas-week snow, the Worker's side (src/snow.ts, src/homepage.ts, src/hero.ts). The browser side is in
// snow-browser.test.ts.

const SITE = new URL('https://ai-portal-library.dev/');
const at = (iso: string) => new Date(iso);

describe('the snow season, in Taipei time', () => {
  it('is one constant: Dec 21 to Dec 27, 2026', () => {
    expect(SNOW_SEASON).toEqual({ from: '2026-12-21', to: '2026-12-27' });
  });

  it('starts at midnight on Dec 21 in Taipei (16:00 UTC the day before)', () => {
    expect(taipeiDate(at('2026-12-20T15:59:59.999Z'))).toBe('2026-12-20');
    expect(snowOn(SITE, at('2026-12-20T15:59:59.999Z'))).toBe(false);
    expect(taipeiDate(at('2026-12-20T16:00:00Z'))).toBe('2026-12-21');
    expect(snowOn(SITE, at('2026-12-20T16:00:00Z'))).toBe(true);
  });

  it('includes all of Dec 27 in Taipei and ends at midnight', () => {
    expect(snowOn(SITE, at('2026-12-27T15:59:59.999Z'))).toBe(true);
    expect(snowOn(SITE, at('2026-12-27T16:00:00Z'))).toBe(false);
  });

  it('goes by Taipei, not UTC: Dec 27 evening in UTC is already Dec 28 in Taipei', () => {
    expect(snowOn(SITE, at('2026-12-27T20:00:00Z'))).toBe(false);
    // Dec 20 in UTC, Dec 21 in Taipei.
    expect(snowOn(SITE, at('2026-12-20T18:00:00Z'))).toBe(true);
  });

  it('is off the rest of the year', () => {
    for (const iso of ['2026-06-01T00:00:00Z', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', '2027-12-23T00:00:00Z']) {
      expect(snowOn(SITE, at(iso)), iso).toBe(false);
    }
  });

  it('on localhost only, ?snow=1 forces it on and ?snow=0 off', () => {
    const outside = at('2026-07-01T00:00:00Z'), inside = at('2026-12-23T00:00:00Z');
    for (const host of ['http://localhost:8787', 'http://127.0.0.1:8787']) {
      expect(snowOn(new URL(`${host}/?snow=1`), outside), host).toBe(true);
      expect(snowOn(new URL(`${host}/?snow=0`), inside), host).toBe(false);
      expect(snowOn(new URL(`${host}/`), inside), host).toBe(true);
      expect(snowOn(new URL(`${host}/`), outside), host).toBe(false);
    }
    // Anywhere else the parameter means nothing.
    expect(snowOn(new URL('https://ai-portal-library.dev/?snow=1'), outside)).toBe(false);
    expect(snowOn(new URL('https://ai-portal-library.dev/?snow=0'), inside)).toBe(true);
    expect(snowOn(new URL('https://ai-portal-library-dev.example.workers.dev/?snow=1'), outside)).toBe(false);
  });
});

describe('the pause button\'s labels', () => {
  it('name the whole animation while it snows, and the slideshow otherwise', () => {
    const plain = heroHtml(heroData(16), 'site.test');
    expect(plain).toContain('aria-label="Pause the weekly slideshow" data-pause-label="Pause the weekly slideshow" data-play-label="Play the weekly slideshow"');
    const snowy = heroHtml(heroData(16), 'site.test', true);
    expect(snowy).toContain('aria-label="Pause the animation" data-pause-label="Pause the animation" data-play-label="Play the animation"');
    expect(PAUSE_LABELS.snow).toEqual({ pause: 'Pause the animation', play: 'Play the animation' });
  });

  it('shows the button while it snows even when the slideshow has nothing to play', () => {
    expect(heroHtml(heroData(1), 'site.test')).not.toContain('dh-pause');
    expect(heroHtml(heroData(1), 'site.test', true)).toContain('class="dh-pause"');
  });
});

describe('the homepage adds the script only in the snow\'s week', () => {
  const INDEX_HTML = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  let t: ReturnType<typeof makeEnv>;
  beforeEach(() => {
    t = makeEnv();
    (t.env as unknown as { ASSETS: unknown }).ASSETS = {
      async fetch() { return new Response(INDEX_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } }); },
    };
  });
  afterEach(() => { vi.useRealTimers(); });

  const page = async (url: string, iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(iso));
    const res = await handleHomepage(new Request(url), t.env);
    return await res.text();
  };

  it('in the week: one script tag, right after the hero\'s own script', async () => {
    const html = await page('https://ai-portal-library.dev/', '2026-12-23T04:00:00Z');
    expect(html.split(SNOW_SCRIPT).length - 1).toBe(1);
    expect(html).toContain(`<script src="/diagonal-header.js" defer></script>\n  ${SNOW_SCRIPT}`);
  });

  it('outside it: no script, no mention of snow, on either side of the edges', async () => {
    for (const iso of ['2026-12-20T15:59:59Z', '2026-12-27T16:00:00Z', '2026-11-01T00:00:00Z']) {
      const html = await page('https://ai-portal-library.dev/', iso);
      expect(html, iso).not.toContain('snow');
    }
    for (const iso of ['2026-12-20T16:00:00Z', '2026-12-27T15:59:59Z']) {
      expect(await page('https://ai-portal-library.dev/', iso), iso).toContain(SNOW_SCRIPT);
    }
  });

  it('?snow= works on localhost and nowhere else', async () => {
    expect(await page('http://localhost:8787/?snow=1', '2026-07-01T00:00:00Z')).toContain(SNOW_SCRIPT);
    expect(await page('http://localhost:8787/?snow=0', '2026-12-23T04:00:00Z')).not.toContain(SNOW_SCRIPT);
    expect(await page('https://ai-portal-library.dev/?snow=1', '2026-07-01T00:00:00Z')).not.toContain(SNOW_SCRIPT);
  });

  it('withSnow falls back to the end of the body', () => {
    expect(withSnow('<body><p>x</p></body>')).toBe(`<body><p>x</p>  ${SNOW_SCRIPT}\n</body>`);
  });
});
