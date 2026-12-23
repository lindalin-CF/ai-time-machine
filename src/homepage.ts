import type { Env } from "./types";
import { statsPayload, capturesPayload, cached, weekLabel } from "./api";
import { latestWeek, listWeeks } from "./db";
import { heroWeeks, heroHtml, HERO_SLOT } from "./hero";
import { esc, jsonLdScript, ORIGIN, FEED_URL, FEED_DESCRIPTION, SITE_PERSON, LICENSE_URL } from "./portal-page";
import { SYSTEM_TEST_WEEKS } from "./analysis";
import { consentMode, withConsentAttr } from "./consent";
import { snowOn, SNOW_SCRIPT } from "./snow";

type Stats = Awaited<ReturnType<typeof statsPayload>>;
type Captures = { week?: string; label: string; captures: { slug: string; portal: string; company: string; status: string }[] } | null;
/** First and last archived week (YYYY-MM-DD), leaving out the system-test weeks. */
export type Coverage = { from: string; to: string } | null;

/**
 * Homepage structured data: the site (WebSite), its weekly archive (Dataset) and, when there is a latest week, the
 * products its cards show (ItemList). The cards show only the product name, so the company lives here as publisher.
 */
export function homepageJsonLd(coverage: Coverage, products: { slug: string; portal: string; company: string }[] = []): unknown {
  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: "AI Interface Library", url: `${ORIGIN}/`, description: FEED_DESCRIPTION, inLanguage: "en", publisher: SITE_PERSON },
      {
        "@type": "Dataset",
        name: "AI Interface Library: weekly AI product interface captures",
        description: "Weekly desktop and mobile screenshots of the first screen of AI products such as ChatGPT, Claude and Gemini, each with a short design analysis of layout, visual hierarchy, text contrast and menu changes.",
        url: `${ORIGIN}/`,
        inLanguage: "en",
        license: LICENSE_URL,
        ...(coverage ? { temporalCoverage: `${coverage.from}/${coverage.to}` } : {}),
        distribution: { "@type": "DataDownload", encodingFormat: "application/rss+xml", contentUrl: FEED_URL },
      },
      ...(products.length
        ? [{
            "@type": "ItemList",
            name: "AI products in the latest week",
            itemListElement: products.map((p, i) => ({
              "@type": "ListItem",
              position: i + 1,
              item: { "@type": "SoftwareApplication", name: p.portal, url: `${ORIGIN}/portals/${p.slug}`, publisher: { "@type": "Organization", name: p.company } },
            })),
          }]
        : []),
    ],
  };
}

/**
 * Fill the static homepage (public/index.html) with real content so crawlers see more than
 * placeholders: the three stats, the hero's card row (`hero`, from src/hero.ts heroHtml), the week heading, and a link to every portal in the latest week.
 * public/app.js later renders the same stats and heading, and the .js class hides the link list
 * (the cards link to the same pages), so visitors with JavaScript see no change.
 */
export function renderHomepage(html: string, stats: Stats, latest: Captures, coverage: Coverage = null, hero: string | null = null): string {
  // Built from the week's date, as public/app.js does, so the heading never shows a raw date.
  const heading = latest ? (latest.week && /^\d{4}-\d{2}-\d{2}$/.test(latest.week) ? weekLabel(latest.week) : latest.label) : "No captures yet";
  const items = (latest?.captures ?? [])
    .map((c) => `\n        <li><a href="/portals/${esc(c.slug)}">${esc(c.portal)}</a> <span>${esc(c.company)}</span></li>`)
    .join("");
  return html
    .replace(/(<dd data-stat="(screenshots|portals|weeks)">)–(<\/dd>)/g, (_, open: string, key: keyof Stats, close: string) => `${open}${stats[key]}${close}`)
    .replace(HERO_SLOT, () => hero ?? HERO_SLOT)
    .replace('<h2 id="weekHeading">Loading…</h2>', `<h2 id="weekHeading">${esc(heading)}</h2>`)
    // The heading's week links to its digest; public/app.js points it at the week picked later.
    .replace('<a class="btn-secondary" id="weekDigest" href="/weeks" hidden>', () => latest?.week ? `<a class="btn-secondary" id="weekDigest" href="/weeks/${esc(latest.week)}">` : '<a class="btn-secondary" id="weekDigest" href="/weeks" hidden>')
    // The static WebSite block (kept for when the database can't be read) becomes WebSite + Dataset.
    .replace(/ *<script type="application\/ld\+json">[\s\S]*?<\/script>\n/, () => jsonLdScript(homepageJsonLd(coverage, latest?.captures ?? [])))
    .replace(/(<ul class="portal-index" id="portalIndex"[^>]*>)(<\/ul>)/, (_, open: string, close: string) => `${open}${items}${items ? "\n      " : ""}${close}`);
}

/** The page with the snow's script after the hero's own one (or before </body> if that tag ever moves). */
export function withSnow(html: string): string {
  const after = '<script src="/diagonal-header.js" defer></script>';
  return html.includes(after) ? html.replace(after, () => `${after}\n  ${SNOW_SCRIPT}`) : html.replace("</body>", () => `  ${SNOW_SCRIPT}\n</body>`);
}

export async function handleHomepage(request: Request, env: Env): Promise<Response> {
  // A fresh GET so conditional request headers never turn the asset into an empty 304.
  const asset = await env.ASSETS.fetch(new Request(new URL("/", request.url)));
  if (!asset.ok) return asset;
  const html = await asset.text();
  const headers = new Headers(asset.headers);
  headers.delete("content-length");
  headers.delete("etag");
  // The page carries this visitor's consent region, so no shared cache may store it.
  headers.set("cache-control", "private, no-cache");

  let body = html;
  const url = new URL(request.url);
  // Christmas week (src/snow.ts): one script tag, nothing at all outside it.
  const snow = snowOn(url);
  try {
    const week = await latestWeek(env);
    const [stats, latest, weeks, hero] = await Promise.all([
      statsPayload(env), week ? capturesPayload(env, week) : null, listWeeks(env),
      // The card row is decoration: without it the hero still has its title, sentence and stats, so its failure never
      // costs the rest of the page.
      heroWeeks(env).catch((err) => { console.error("hero weeks failed:", err); return null; }),
    ]);
    const archived = weeks.map((w) => w.week).filter((w) => !SYSTEM_TEST_WEEKS.includes(w)); // newest first
    const heroMarkup = hero ? heroHtml(hero, url.hostname, snow) : null;
    body = renderHomepage(html, stats, latest, archived.length ? { from: archived.at(-1)!, to: archived[0] } : null, heroMarkup);
  } catch (err) {
    console.error("homepage render failed; serving the static page:", err);
  }
  if (snow) body = withSnow(body);
  body = withConsentAttr(body, consentMode(request));
  return new Response(request.method === "HEAD" ? null : body, { status: asset.status, headers });
}
