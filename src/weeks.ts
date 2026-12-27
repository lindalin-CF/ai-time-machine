// Weekly digests (/weeks/<week>, src/week-page.ts): for each archived week, which portals were captured, which had
// recorded changes, and whether the page is indexable. Menu changes are changeEntries() in src/nav-changes.ts (the same
// lines as the portal timeline); layout changes are the analysis's own L1-L4 summary sentences that Compare shows for
// two consecutive weeks (captureMetrics().layoutChanges: marked changed, never confounded or possibly confounded). Built only from D1 rows and the published analyses' menu data, so nothing new is generated.
import type { Env } from "./types";
import { listPortals, listWeeks, publishedCaptures, sitemapCaptures } from "./db";
import { cached } from "./api";
import { isPublishedAnalysis, SYSTEM_TEST_WEEKS } from "./analysis";
import { weekInWords } from "./format";
import { changes, planChanges } from "./portal-page";
import { captureMetrics } from "./capture-metrics";

export type DigestChange = { phrase: string; sentence: string; weight: number };
/**
 * A portal with recorded changes in the week, against the week its analysis compared with: menu changes (`changes`)
 * and layout changes (`layout`, whole sentences), either of which may be empty.
 */
export type DigestPortal = { slug: string; name: string; previousWeek: string; changes: DigestChange[]; layout: string[]; seasonal?: string[] };

/** A portal's seasonal effects in the week (ChangeEntry.seasonal), as timeline phrases. Not a lasting change. */
export type DigestSeasonal = { slug: string; name: string; phrases: string[] };

export type WeekDigest = {
  week: string;
  /** Portals with a successful capture that week, portal order. */
  captured: { slug: string; name: string }[];
  /** How many of those captures have a published analysis. */
  published: number;
  /** Portals with recorded menu or layout changes, portal order. Seasonal effects alone don't put a portal here. */
  changed: DigestPortal[];
  /**
   * Portals with seasonal effects this week, portal order. A changed portal also lists its own in `changed[].seasonal`;
   * the page shows the others on their own. Digests cached before seasonal effects were added have none.
   */
  seasonal?: DigestSeasonal[];
  /** Portals whose account plan changed this week (src/plan.ts), portal order: their differences are not product changes. */
  planChanged: { slug: string; name: string }[];
  /** False for the system-test weeks and weeks without a published analysis: noindex, and left out of the sitemap, llms.txt and /weeks. */
  indexable: boolean;
  /** Newest capture or analysis publish of the week (W3C datetime, whole seconds). */
  lastmod?: string;
  /** Desktop screenshots of the changed portals, as the page shows them. */
  images: { key: string; slug: string; capturedAt: string }[];
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Every archived week's digest, newest first (cached like the sitemap). */
export async function weekDigests(env: Env): Promise<WeekDigest[]> {
  return await cached(env, "cache:week-digests", 300, async () => {
    const [weeks, portals, caps, published, entries] = await Promise.all([listWeeks(env), listPortals(env), sitemapCaptures(env), publishedCaptures(env), changes(env)]);
    const plans = await planChanges(env);
    const order = new Map(portals.map((p, i) => [p.slug, i]));
    const names = new Map(portals.map((p) => [p.slug, p.name]));
    const byOrder = (a: { slug: string }, b: { slug: string }) => order.get(a.slug)! - order.get(b.slug)!;
    return weeks.map(({ week }) => {
      const mine = caps.filter((c) => c.week === week && names.has(c.slug)).sort(byOrder);
      const pub = published.filter((r) => r.week === week && isPublishedAnalysis(r));
      const changed: DigestPortal[] = [];
      const seasonal: DigestSeasonal[] = [];
      for (const e of entries) {
        if (e.week !== week || !names.has(e.slug)) continue;
        if (e.seasonal) {
          let s = seasonal.find((x) => x.slug === e.slug);
          if (!s) seasonal.push((s = { slug: e.slug, name: e.name, phrases: [] }));
          s.phrases.push(e.phrase);
          continue;
        }
        let p = changed.find((x) => x.slug === e.slug);
        if (!p) changed.push((p = { slug: e.slug, name: e.name, previousWeek: e.previousWeek, changes: [], layout: [] }));
        p.changes.push({ phrase: e.phrase, sentence: e.sentence, weight: e.weight ?? 0 });
      }
      for (const r of pub) {
        if (!names.has(r.slug)) continue;
        const lc = captureMetrics(r)?.layoutChanges; // empty when the plan changed
        if (!lc?.sentences.length) continue;
        let p = changed.find((x) => x.slug === r.slug);
        if (!p) changed.push((p = { slug: r.slug, name: names.get(r.slug)!, previousWeek: lc.previousWeek, changes: [], layout: [] }));
        if (p.previousWeek === lc.previousWeek) p.layout.push(...lc.sentences);
      }
      changed.sort(byOrder);
      seasonal.sort(byOrder);
      for (const s of seasonal) {
        const p = changed.find((x) => x.slug === s.slug);
        if (p) p.seasonal = s.phrases;
      }
      const planChanged = plans.filter((e) => e.week === week && names.has(e.slug)).map((e) => ({ slug: e.slug, name: names.get(e.slug)! })).sort(byOrder);
      const times = [...mine.map((c) => c.captured_at), ...pub.map((r) => r.analysis_published_at)].map((t) => Date.parse(t ?? "")).filter((n) => !Number.isNaN(n));
      const images = changed
        .map((p) => mine.find((c) => c.slug === p.slug))
        .filter((c): c is NonNullable<typeof c> => !!c?.r2_key)
        .map((c) => ({ key: c.r2_key!, slug: c.slug, capturedAt: c.captured_at }));
      return {
        week,
        captured: mine.map((c) => ({ slug: c.slug, name: names.get(c.slug)! })),
        published: pub.length,
        changed,
        seasonal,
        planChanged,
        indexable: !SYSTEM_TEST_WEEKS.includes(week) && pub.length > 0,
        ...(times.length ? { lastmod: new Date(Math.max(...times)).toISOString().replace(/\.\d{3}Z$/, "Z") } : {}),
        images,
      };
    });
  });
}

/** "the sidebar item More is now labeled Explore." -> "the sidebar item More is now labeled Explore" */
const clause = (sentence: string) => sentence.replace(/\.$/, "");

/** A portal with only layout changes, in the summary: its sentences don't fit "in <Name>, …", so it says this. */
const LAYOUT_ONLY: DigestChange = { phrase: "Layout changed", sentence: "the layout changed.", weight: -1 };

/**
 * The most notable change of each changed portal (renames first, then added or removed items, src/nav-changes.ts,
 * then portals with only layout changes), at most `max` portals.
 */
export function notableChanges(d: WeekDigest, max = 3): { name: string; sentence: string }[] {
  return d.changed
    .map((p, i) => ({ i, name: p.name, top: p.changes.length ? p.changes.reduce((best, c) => (c.weight > best.weight ? c : best)) : LAYOUT_ONLY }))
    .sort((a, b) => b.top.weight - a.top.weight || a.i - b.i)
    .slice(0, max)
    .map((x) => ({ name: x.name, sentence: x.top.sentence }));
}

/** The paragraph at the top of a weekly digest, also its meta description (shortened) and Markdown summary. */
export function weekSummary(d: WeekDigest): string {
  const when = `In the week of ${weekInWords(d.week)}`;
  if (!d.captured.length) return `${when}, no AI portals were captured.`;
  const out = [`${when}, AI Interface Library captured ${plural(d.captured.length, "AI portal", "AI portals")}.`];
  if (!d.published) {
    out.push("Their design analyses are not published yet, so no changes are recorded.");
  } else if (!d.changed.length) {
    out.push("No menu or layout changes were recorded compared with the week before.");
  } else {
    out.push(`${d.changed.length} of them had changes compared with the week before.`);
    const top = notableChanges(d);
    out.push(`${top.length === 1 ? "Most notable change" : "Most notable changes"}: ${top.map((t) => `in ${t.name}, ${clause(t.sentence)}`).join("; ")}.`);
  }
  return out.join(" ");
}

/** One line for the /weeks index and llms.txt: "15 portals captured, 3 with changes". */
export function weekLine(d: WeekDigest): string {
  const captured = `${plural(d.captured.length, "portal", "portals")} captured`;
  if (!d.published) return `${captured}, analyses not published yet`;
  return `${captured}, ${d.changed.length ? `${d.changed.length} with changes` : "no changes"}`;
}

/** The newest indexable digest week, for the links from the homepage and /changes. */
export function latestIndexableWeek(digests: WeekDigest[]): string | null {
  return digests.find((d) => d.indexable)?.week ?? null;
}
