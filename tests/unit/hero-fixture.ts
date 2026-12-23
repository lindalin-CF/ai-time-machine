// The homepage hero's card row as the Worker renders it (src/hero.ts heroHtml), for the browser tests: `real` weeks of
// Claude with a screenshot, newest first from 2026-12-14, then the three early test weeks as blank cards.
import { heroHtml, type HeroData } from '../../src/hero';

export function heroData(real: number, blanks = 3): HeroData {
  const weeks = Array.from({ length: real + blanks }, (_, i) => {
    const week = new Date(Date.UTC(2026, 11, 14) - i * 7 * 864e5).toISOString().slice(0, 10);
    return { week, shot: i < real ? `/img/shots/${week}/claude.local.png?v=1` : null };
  });
  return { slug: 'claude', name: 'Claude', latest: weeks[0].week, weeks };
}

/** The markup for openSite({ hero }). */
export const heroFixture = (real = 16, blanks = 3) => heroHtml(heroData(real, blanks), 'site.test');
