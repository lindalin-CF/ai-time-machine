import puppeteer from "@cloudflare/puppeteer";
import type { Env, PortalRow, CaptureRow } from "./types";
import type { Plan } from "./plan";
import { parseImageSize } from "./image-size";
import { getPortal, paletteFromBrand, upsertCapture, refreshWeekCount, upsertWeek, upsertMobileCapture, CACHE_VERSION } from "./db";

const VIEWPORT = { width: 1280, height: 800 };

/**
 * Capture a single portal for a given week:
 *  Browser Rendering -> PNG -> R2 -> D1 (analysis pending).
 * Throws on hard failure so the Queue can retry.
 */
export async function capturePortal(env: Env, week: string, slug: string): Promise<void> {
  const portal = await getPortal(env, slug);
  if (!portal) throw new Error(`unknown portal: ${slug}`);

  const id = `${slug}-${week}`;

  // What (if anything) is already stored for this portal this week?
  const existing = await env.DB.prepare(
    `SELECT status, r2_key FROM captures WHERE id = ?`
  ).bind(id).first<{ status: string; r2_key: string | null }>();

  // Never let a cloud Browser Rendering run clobber a screenshot you uploaded from the
  // local agent (your real signed-in browser). Those are stored under a *.local.png key.
  if (existing && existing.status === "ok" && existing.r2_key && existing.r2_key.endsWith(".local.png")) {
    return;
  }

  let png: Uint8Array;
  try {
    png = await screenshot(env, portal);
  } catch (err) {
    // Only record a failure if we're not overwriting an already-good capture.
    if (!(existing && existing.status === "ok" && existing.r2_key)) {
      await upsertCapture(env, baseRow(portal, week, id, null, "error"));
      await invalidate(env, week);
    }
    throw err; // let the Queue retry
  }

  await storeCapture(env, week, portal, png, "cloud");
}

/**
 * Store a captured PNG: ensure the week row exists -> R2 -> D1 (analysis reset to pending) -> cache bust.
 * Shared by the cloud Browser Rendering path (capturePortal) and the local-upload endpoint (/api/upload),
 * so a screenshot taken on your own machine flows through the exact same storage pipeline.
 */
export async function storeCapture(
  env: Env,
  week: string,
  portal: PortalRow,
  png: Uint8Array,
  source: "cloud" | "local" = "cloud",
  variant: "desktop" | "mobile" = "desktop",
  /** The account plan the screenshot was taken with (src/plan.ts); cloud captures don't know it. */
  plan: Plan | null = null,
): Promise<void> {
  const id = `${portal.slug}-${week}`;

  // Mobile: store the phone-viewport shot under a distinct key and record it on
  // the row WITHOUT re-running analysis or touching the desktop screenshot.
  if (variant === "mobile") {
    const mobileKey = source === "local"
      ? `shots/${week}/${portal.slug}.mobile.local.png`
      : `shots/${week}/${portal.slug}.mobile.png`;
    await upsertWeek(env, week, weekLabelLocal(week));
    await putKeepingOld(env, mobileKey, png);
    // Every new screenshot is held until /release-week, cloud or local (only redacted captures are released).
    await upsertMobileCapture(env, week, portal, mobileKey, plan, true);
    await refreshWeekCount(env, week);
    await invalidate(env, week);
    return;
  }

  // Local (signed-in) uploads use a distinct key so cloud runs can recognise + preserve them.
  // Every capture, cloud or local, is held (never public) until the week is released after redaction.
  const r2Key = source === "local"
    ? `shots/${week}/${portal.slug}.local.png`
    : `shots/${week}/${portal.slug}.png`;

  await upsertWeek(env, week, weekLabelLocal(week));
  await putKeepingOld(env, r2Key, png);

  // A new desktop screenshot invalidates any earlier analysis. The guideline analysis is
  // produced locally and attached later via POST /api/analysis.
  // Record the screenshot's real size (a local upload can differ from the cloud viewport).
  const size = parseImageSize(png) ?? VIEWPORT;
  const row: CaptureRow = {
    ...baseRow(portal, week, id, r2Key, "ok"),
    width: size.width,
    height: size.height,
    plan,
    held: 1,
    palette: JSON.stringify(paletteFromBrand(portal.brand)),
    analysis: "",
    analysis_by: "pending",
    analysis_json: null,
    analysis_version: null,
  };
  await upsertCapture(env, row);
  await refreshWeekCount(env, week);
  await invalidate(env, week);
}

/** Prefix of the private copies of replaced screenshots. GET /img/<key> never serves them (handleImage). */
export const ARCHIVE_PREFIX = "archive/";

const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

async function sha1(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Store a screenshot at `key` without losing what is there (CLAUDE.md "Screenshot safety"). An existing object with
 * different bytes is first copied to archive/<key>.<UTC timestamp>.png (-2, -3 … if taken), and the copy is read back
 * and checked byte for byte; only then is `key` replaced. A failed check throws before anything is replaced.
 * Returns the archive key, or null when nothing was replaced.
 */
export async function putKeepingOld(env: Env, key: string, bytes: Uint8Array, now = new Date()): Promise<string | null> {
  let archiveKey: string | null = null;
  const old = await env.SHOTS.get(key);
  if (old) {
    const oldBytes = await old.arrayBuffer();
    const oldSha = await sha1(oldBytes);
    if (oldSha === (await sha1(bytes))) return null; // the same screenshot again: nothing to replace
    const base = `${ARCHIVE_PREFIX}${key}.${utcStamp(now)}.png`;
    archiveKey = base;
    for (let n = 2; await env.SHOTS.head(archiveKey); n++) archiveKey = base.replace(/\.png$/, `-${n}.png`);
    await env.SHOTS.put(archiveKey, oldBytes, { httpMetadata: { contentType: old.httpMetadata?.contentType ?? "image/png" } });
    const copy = await env.SHOTS.get(archiveKey);
    const copyBytes = copy ? await copy.arrayBuffer() : null;
    if (!copyBytes || !copyBytes.byteLength || copyBytes.byteLength !== oldBytes.byteLength || (await sha1(copyBytes)) !== oldSha) {
      throw new Error(`archiving ${key} to ${archiveKey} failed verification; ${key} was not replaced`);
    }
  }
  await env.SHOTS.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  return archiveKey;
}

function weekLabelLocal(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  const m = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `Week of ${m} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function baseRow(p: PortalRow, week: string, id: string, r2Key: string | null, status: string): CaptureRow {
  return {
    id, week, slug: p.slug, portal: p.name, company: p.company, url: p.url, brand: p.brand,
    r2_key: r2Key, r2_key_mobile: null, width: VIEWPORT.width, height: VIEWPORT.height,
    palette: JSON.stringify(paletteFromBrand(p.brand)),
    analysis: "", analysis_by: "sample", analysis_json: null, analysis_version: null, status,
    captured_at: new Date().toISOString(),
  };
}

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

async function screenshot(env: Env, portal: PortalRow): Promise<Uint8Array> {
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    await page.setUserAgent(USER_AGENT);

    // Cloud captures are always logged out: no cookies or other session data are injected.
    const settle = portal.wait_for ?? 4000;
    await page.goto(portal.url, { waitUntil: "networkidle2", timeout: 30000 });
    await new Promise((r) => setTimeout(r, settle));
    const buf = (await page.screenshot({ type: "png", fullPage: false })) as Uint8Array;
    return buf;
  } finally {
    await browser.close();
  }
}

/** Bust the KV API caches a capture change affects. Keys carry the same prefix `cached()` in api.ts adds. */
export async function invalidate(env: Env, week: string): Promise<void> {
  await Promise.all([
    env.CACHE.delete(`${CACHE_VERSION}:cache:captures:${week}`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:weeks`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:stats`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:sitemap`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:feed`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:changes`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:plan-changes`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:facts`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:compare-pairs`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:week-digests`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:hero-weeks`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:llms`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:llms-full`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:voice-context:typed`),
    env.CACHE.delete(`${CACHE_VERSION}:cache:voice-context:spoken`),
  ]);
}
