// The homepage hero's diagonal card row (public/diagonal-header.js moves it): one paper card per archived week, newest
// first, along a 20 degree row in a 1240 x 600 SVG. One card is lifted, black and dated; the viewer in front shows that
// week's desktop screenshot of one product (HERO_PORTAL). The Worker renders the first state, so the hero is complete
// before any script runs; the script only changes which card is selected.
import type { Env } from "./types";
import { cached } from "./api";
import { getPortal, listWeeks, notHeld } from "./db";
import { SYSTEM_TEST_WEEKS } from "./analysis";
import { esc, portalWeekPath, shotUrl } from "./portal-page";
import { weekInWords } from "./format";
import { CANONICAL_HOST } from "./host";

/** The product the hero shows, week by week. One setting, so it can be switched later. */
export const HERO_PORTAL = "claude";

// Geometry, in the SVG's units (1 = 1px on a 1240px wide panel). public/diagonal-header.js has the same numbers.
export const CARD_W = 236, CARD_H = 300, STEP = 36, GAP = 40, LIFT = 92, RADIUS = 13;
export const SHOT_H = CARD_W * 10 / 16; // 147.5: a 1280 x 800 screenshot at the card's width
/** The card selected before the slideshow starts (the reference's first state), or the next older real one. */
export const START = 4;
/** The viewer shows the screenshot at about 236px; this is the size the Library cards already ask for. */
export const THUMB_WIDTH = 800;

/** One week of the row. `shot` is the screenshot's /img URL, or null for a blank card (test week, no capture). */
export type HeroWeek = { week: string; shot: string | null };
export type HeroData = { slug: string; name: string; latest: string | null; weeks: HeroWeek[] };

/**
 * The hero's weeks, newest first: every public week, each with the portal's public desktop screenshot. The system-test
 * weeks and weeks without a desktop capture are blank. Held captures (and the weeks they are in) are left out.
 * Null when the portal doesn't exist. Cached on its own key, which invalidate() in src/capture.ts clears.
 */
export async function heroWeeks(env: Env, slug = HERO_PORTAL): Promise<HeroData | null> {
  return await cached(env, "cache:hero-weeks", 300, async () => {
    const portal = await getPortal(env, slug);
    if (!portal) return null;
    const [weeks, shots] = await Promise.all([
      listWeeks(env),
      env.DB.prepare(
        `SELECT c.week AS week, c.r2_key AS r2_key, c.captured_at AS captured_at FROM captures c
         WHERE c.slug = ? AND c.status = 'ok' AND c.r2_key IS NOT NULL AND ${await notHeld(env)}`
      ).bind(slug).all<{ week: string; r2_key: string; captured_at: string }>(),
    ]);
    const byWeek = new Map((shots.results ?? []).map((r) => [r.week, r]));
    return {
      slug,
      name: portal.name,
      latest: weeks[0]?.week ?? null,
      weeks: weeks.map(({ week }) => {
        const r = SYSTEM_TEST_WEEKS.includes(week) ? undefined : byWeek.get(week);
        return { week, shot: r ? shotUrl(r.r2_key, slug, r.captured_at) : null };
      }),
    };
  });
}

/**
 * The screenshot the viewer loads: the Library cards' Cloudflare Image Transformations copy (public/app.js thumbUrl)
 * on the production host, where transformations are enabled, and the original anywhere else.
 */
export function heroImageUrl(src: string, host: string): string {
  return host === CANONICAL_HOST && src.startsWith("/img/")
    ? `/cdn-cgi/image/width=${THUMB_WIDTH},fit=scale-down,format=auto,onerror=redirect${src}`
    : src;
}

/** The card selected first: START, or the next older week with a screenshot, or the newest one; -1 if none has one. */
export function startIndex(weeks: HeroWeek[]): number {
  const later = weeks.findIndex((w, i) => i >= START && w.shot);
  return later >= 0 ? later : weeks.findIndex((w) => w.shot);
}

/** Card i's offset along the row when card `sel` is selected. */
export const cardX = (i: number, sel: number) => (i + 1) * STEP + (sel >= 0 && i >= sel ? GAP : 0);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-16" -> "Nov 16" */
export const shortDate = (week: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(week);
  return m ? `${MONTHS[Number(m[1]) - 1]} ${Number(m[2])}` : week;
};

/** The static page's empty card row (public/index.html), which the Worker replaces with heroHtml(). */
export const HERO_SLOT = '<svg class="dh-scene" viewBox="0 0 1240 600" aria-hidden="true"></svg>';

/** The pause button's labels: the slideshow's, or, while it snows (src/snow.ts), the whole animation's. */
export const PAUSE_LABELS = {
  slideshow: { pause: "Pause the weekly slideshow", play: "Play the weekly slideshow" },
  snow: { pause: "Pause the animation", play: "Play the animation" },
} as const;

/**
 * The card row, the viewer and the pause button, in their first state. `host` picks the image URL (heroImageUrl).
 * `snow`: the snow runs too (src/snow.ts), so the button is labelled for the whole animation and shows even when the
 * slideshow has nothing to play.
 */
export function heroHtml(d: HeroData, host: string, snow = false): string {
  const sel = startIndex(d.weeks);
  const real = d.weeks.filter((w) => w.shot).length;
  const card = (w: HeroWeek, i: number) => {
    const on = i === sel;
    const move = `transform:translate(${cardX(i, sel)}px,${on ? -LIFT : 0}px)`;
    const face = `<g class="dh-move" style="${move}"><rect class="dh-card dh-face" width="${CARD_W}" height="${CARD_H}" rx="${RADIUS}"/><text x="16" y="42">${esc(shortDate(w.week))}</text></g>`;
    if (!w.shot) return `<g class="dh-week is-empty" aria-hidden="true">${face}</g>`;
    return `<a class="dh-week${on ? " is-on" : ""}" href="${esc(portalWeekPath(d.slug, w.week, d.latest))}" aria-label="${esc(`${d.name}, week of ${weekInWords(w.week)}`)}"`
      + ` data-i="${i}" data-week="${esc(w.week)}" data-shot="${esc(heroImageUrl(w.shot, host))}">${face}</a>`;
  };
  // Oldest first, so the newer cards are painted over the older ones.
  const cards = d.weeks.map(card).reverse().join("");
  const box = (cls: string) => `<rect class="dh-card${cls}" width="${CARD_W}" height="${CARD_H}" rx="${RADIUS}"/>`;
  const shown = sel >= 0 ? d.weeks[sel] : null;
  const viewer = shown
    ? `<a class="dh-viewer" href="${esc(portalWeekPath(d.slug, shown.week, d.latest))}" aria-label="${esc(`Open ${d.name}, week of ${weekInWords(shown.week)}`)}">`
      + `<clipPath id="dh-viewer-clip">${box("")}</clipPath>${box(" dh-back")}`
      + `<g clip-path="url(#dh-viewer-clip)"><image href="${esc(heroImageUrl(shown.shot!, host))}" width="${CARD_W}" height="${SHOT_H}" preserveAspectRatio="xMidYMid slice"/></g>`
      + `<path d="M0 ${SHOT_H}H${CARD_W}"/>${box(" dh-edge")}<text x="222" y="180">${esc(d.name)}</text></a>`
    : "";
  const svg = `<svg class="dh-scene" viewBox="0 0 1240 600" preserveAspectRatio="xMaxYMax slice" role="group" aria-label="${esc(`${d.name}, week by week`)}"`
    + ` data-portal="${esc(d.name)}"><g class="dh-row" transform="translate(470 452) rotate(-20)">${cards}${viewer}</g></svg>`;
  // Nothing to play with fewer than two screenshots, unless it snows. The script reads both labels from the button.
  const labels = snow ? PAUSE_LABELS.snow : PAUSE_LABELS.slideshow;
  const pause = real > 1 || snow
    ? `<button class="dh-pause" type="button" aria-label="${labels.pause}" data-pause-label="${labels.pause}" data-play-label="${labels.play}"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3 2h4v12H3zM9 2h4v12H9z"/></svg></button>`
    : "";
  return svg + pause;
}
