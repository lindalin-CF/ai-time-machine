// Plain-English menu (N1) facts for /changes, the Markdown pages and /llms-full.txt. Built only from
// captureMetrics() output (src/capture-metrics.ts), so nothing beyond its whitelisted names is shown.
// public/analytics-canvas.js words the same changes for the canvas; tests/unit/aeo.test.ts checks they agree.
import { captureMetrics, type NavChange, type NavItem, type SeasonalChange } from "./capture-metrics";
import { isPublishedAnalysis, SYSTEM_TEST_WEEKS } from "./analysis";
import type { PublishedCapture } from "./db";
import { regionName } from "../public/analytics-canvas.js";

export { regionName };

/** One change as a sentence that continues after "<Portal>: ", e.g. "the Scheduled item in the side menu is now labeled Tasks." */
export function navChangeSentence(c: NavChange): string {
  const r = regionName(c.region);
  if (c.picker) return c.change === "added" ? `a model picker now appears in ${r}.` : `the model picker no longer appears in ${r}.`;
  if (c.change === "icon_changed") return `the icon of a button in ${r} changed (${c.previous} → ${c.current}).`;
  // An item without text has no recorded name: its icon_label only describes the icon's shape.
  if (c.icon) {
    return c.change === "added"
      ? `a new unlabelled icon (${c.current}) was added to ${r}.`
      : `an unlabelled icon (${c.previous}) no longer appears in ${r}.`;
  }
  if (c.change === "renamed") return `the ${c.previous} item in ${r} is now labeled ${c.current}.`;
  if (c.change === "added") return `a new ${c.current} item appears in ${r}.`;
  return `the ${c.previous} item no longer appears in ${r}.`;
}

/** One change as a short phrase for a timeline line, e.g. "Scheduled renamed to Tasks" or "Upgrade removed from the bar across the top". */
export function navChangePhrase(c: NavChange): string {
  const r = regionName(c.region);
  const p = (() => {
    if (c.picker) return c.change === "added" ? `model picker added to ${r}` : `model picker removed from ${r}`;
    if (c.change === "icon_changed") return `button icon in ${r} changed (${c.previous} → ${c.current})`;
    if (c.icon) {
      return c.change === "added"
        ? `a new unlabelled icon (${c.current}) added to ${r}`
        : `unlabelled icon (${c.previous}) removed from ${r}`;
    }
    if (c.change === "renamed") return `${c.previous} renamed to ${c.current}`;
    if (c.change === "added") return `${c.current} added to ${r}`;
    return `${c.previous} removed from ${r}`;
  })();
  return p[0].toUpperCase() + p.slice(1);
}

/** Label that marks a seasonal effect wherever it is listed. */
export const SEASONAL_PREFIX = "Seasonal, may be temporary:";

/** A seasonal effect as a sentence after "<Portal>: " and as a timeline phrase (the same text). */
export function seasonalChangeSentence(c: SeasonalChange): string {
  return `${SEASONAL_PREFIX} ${c.label}.`;
}
export function seasonalChangePhrase(c: SeasonalChange): string {
  return `${SEASONAL_PREFIX} ${c.label}`;
}

/** How notable a change is, for a weekly digest's summary: a rename, then an added or removed item, then the model picker, then an icon button. */
export function navChangeWeight(c: NavChange): number {
  if (c.picker) return 1;
  if (c.icon) return 0;
  return c.change === "renamed" ? 3 : 2;
}

/** A menu item as shown in text: its name, "a model picker", or "an icon button (clock icon)" for an item without text. */
export function navItemName(it: NavItem): string {
  if (it.picker) return `a ${it.label}`;
  return it.icon ? `an icon button (${it.label})` : it.label;
}

/**
 * `seasonal`: a seasonal effect (CaptureMetrics.seasonalChanges), listed after the portal's menu changes that week. It is
 * shown wherever the entries are listed, but never counted as a lasting menu change: use lastingChanges() for totals,
 * "latest change" facts and the weekly count of changed products.
 */
export type ChangeEntry = { slug: string; name: string; week: string; previousWeek: string; sentence: string; phrase: string; weight: number; publishedAt: string | null; seasonal?: true };

/** The entries that are lasting menu changes (seasonal effects left out). */
export const lastingChanges = (entries: ChangeEntry[]): ChangeEntry[] => entries.filter((e) => !e.seasonal);

/**
 * Every recorded menu change in published analyses, newest week first (portal order within a week).
 * Rows come from publishedCaptures(); system-test weeks and unpublished analyses are left out.
 */
export function changeEntries(rows: PublishedCapture[]): ChangeEntry[] {
  const out: ChangeEntry[] = [];
  for (const r of rows) {
    if (SYSTEM_TEST_WEEKS.includes(r.week) || !isPublishedAnalysis(r)) continue;
    const m = captureMetrics(r);
    const nc = m?.navChanges;
    if (nc) {
      for (const c of nc.items) {
        out.push({ slug: r.slug, name: r.name, week: r.week, previousWeek: nc.previousWeek, sentence: navChangeSentence(c), phrase: navChangePhrase(c), weight: navChangeWeight(c), publishedAt: r.analysis_published_at });
      }
    }
    const sc = m?.seasonalChanges;
    if (sc) {
      for (const c of sc.items) {
        out.push({ slug: r.slug, name: r.name, week: r.week, previousWeek: sc.previousWeek, sentence: seasonalChangeSentence(c), phrase: seasonalChangePhrase(c), weight: -2, publishedAt: r.analysis_published_at, seasonal: true });
      }
    }
  }
  // Stable sort keeps portal order (and each analysis's own order) within a week.
  return out.sort((a, b) => (a.week === b.week ? 0 : a.week < b.week ? 1 : -1));
}

export type PlanChangeEntry = { slug: string; name: string; week: string };

/**
 * Published analyses whose account plan differs from the portal's previous capture (src/plan.ts), newest week first:
 * their menu changes are left out of changeEntries(), and the surfaces that list a week's differences show
 * PLAN_CHANGE_NOTE instead. Rows come from publishedCaptures(); system-test weeks are left out.
 */
export function planChangeEntries(rows: PublishedCapture[]): PlanChangeEntry[] {
  return rows
    .filter((r) => !SYSTEM_TEST_WEEKS.includes(r.week) && isPublishedAnalysis(r) && captureMetrics(r)?.planChange)
    .map((r) => ({ slug: r.slug, name: r.name, week: r.week }))
    .sort((a, b) => (a.week === b.week ? 0 : a.week < b.week ? 1 : -1));
}
