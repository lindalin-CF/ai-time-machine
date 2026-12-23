import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { expectFooterDialogs, LEGAL_LINE } from './footer-dialogs';

const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');

describe('homepage (public/index.html)', () => {
  it('uses the new site name only', () => {
    expect(html).toContain('<title>AI Interface Library — weekly UI screenshots of ChatGPT, Claude, Gemini &amp; more</title>');
    expect(html).toContain('<meta property="og:title" content="AI Interface Library — weekly UI screenshots of ChatGPT, Claude, Gemini &amp; more" />');
    expect(html).toContain('<meta property="og:site_name" content="AI Interface Library" />');
    expect(html).not.toContain('AI Surface Library');
    expect(html).not.toContain('AI Surface');
  });

  it('has the hero sentence and keeps the search description for meta, og and twitter', () => {
    const SUBTITLE = 'Find UI references from AI products, updated weekly, and compare layout, hierarchy and colour for your next design.';
    const DESCRIPTION = 'Weekly screenshots of AI chatbot interfaces — ChatGPT, Claude, Gemini, Perplexity, Copilot and more — on desktop and mobile, with design analysis and UI changes week by week.';
    for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      expect(html).toContain(`<meta ${tag} content="${DESCRIPTION}" />`);
    }
    // The plain sentence: no keyword annotations, no word-by-word spans.
    expect(html).toContain(`<p class="dh-sub">${SUBTITLE}</p>`);
    expect(html).not.toMatch(/class="(w|kw|ann)[ "]/);
    // The page's only h1 in the Library view is the hero's title.
    const gallery = html.slice(html.indexOf('<div id="galleryView">'), html.indexOf('<!-- /galleryView -->'));
    expect(gallery.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(gallery).toContain('<h1 class="dh-title">AI Interface Library</h1>');
    expect(html).not.toMatch(/visual\s+design\s+system/i);
    expect(html).not.toContain('A living reference');
  });

  it('has the footer sentence first and the copyright line below it', () => {
    const footer = html.match(/<footer class="sitefoot">[\s\S]*?<\/footer>/)![0];
    expect(footer).toContain('<span>Weekly UI reference for AI products</span>');
    expect(footer).not.toContain('served on Cloudflare');
    expect(footer).not.toContain('foot-stack'); // technology tag row removed
    expect(footer).not.toMatch(/<li>/);
    const sentence = footer.indexOf('Independent personal project. Not affiliated with any of the companies featured.');
    const legal = footer.indexOf(LEGAL_LINE);
    expect(sentence).toBeGreaterThan(-1);
    expect(legal).toBeGreaterThan(sentence);
  });

  it('has the Disclaimer and Contact dialogs, closed by default', () => {
    expectFooterDialogs(html);
  });
});
