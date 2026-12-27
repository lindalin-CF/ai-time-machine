import { zipSync } from "fflate";
import type { Env, CaptureRow } from "./types";
import { listPortals, listWeeks, latestWeek, capturesForWeek, getPortal, updateCaptureAnalysis, notHeld, weekReleased, shotVisibility, isListedManualImage, releaseWeek, hasHeldColumn, CACHE_VERSION } from "./db";
import { storeCapture, invalidate, ARCHIVE_PREFIX } from "./capture";
import { validateAnalysis } from "./analysis";
import { captureMetrics } from "./capture-metrics";
import { PLANS, isPlan } from "./plan";
import { imageSizeOf, sampleSize, type ImageSize } from "./image-size";
import { storeVisual, isServableVisual, VISUAL_PREFIX, type VisualUpload } from "./visuals";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

/**
 * Constant-time string comparison: the time taken depends only on the lengths, never on where the strings first
 * differ. Both sides are hashed first (SHA-256), so even the length check compares fixed-size digests.
 */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function requireUploadToken(request: Request, env: Env): Promise<Response | null> {
  const expected = (env as unknown as Record<string, unknown>).UPLOAD_TOKEN;
  if (typeof expected !== "string" || !expected) {
    console.error("[api] UPLOAD_TOKEN secret is not set");
    return json({ error: "server error" }, 500);
  }
  if (!(await hasUploadToken(request, env))) return json({ error: "unauthorized" }, 401);
  return null;
}

/**
 * Whether the request carries the valid UPLOAD_TOKEN (compared in constant time). Public endpoints use it to show
 * held captures to the local scripts for review; a missing or wrong token just gets the public view.
 */
export async function hasUploadToken(request: Request, env: Env): Promise<boolean> {
  const expected = (env as unknown as Record<string, unknown>).UPLOAD_TOKEN;
  if (typeof expected !== "string" || !expected) return false;
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  return await timingSafeEqual(token, expected);
}

/** Token responses can include held captures, so no shared cache may keep them. */
const PRIVATE = { "cache-control": "private, no-store" };

function extFromType(type: string): string {
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  if (type.includes("webp")) return "webp";
  return "png";
}

/** Public image URL for a capture: R2 object when present, else the seeded sample asset. */
function imageUrl(row: CaptureRow): string {
  if (!row.r2_key) return `/samples/${row.slug}.svg`;
  // Version the URL by capture time so a fresh screenshot busts the browser's 24h image cache.
  const v = Date.parse(row.captured_at) || 0;
  return `/img/${row.r2_key}?v=${v}`;
}

/** Public URL for the mobile screenshot, or null when none has been captured. */
function imageMobileUrl(row: CaptureRow): string | null {
  if (!row.r2_key_mobile) return null;
  const v = Date.parse(row.captured_at) || 0;
  return `/img/${row.r2_key_mobile}?v=${v}`;
}

/** Desktop size: the stored capture size, or the sample asset's size when there's no screenshot yet. */
export function desktopSize(row: CaptureRow): ImageSize {
  return row.r2_key ? { width: row.width || 1280, height: row.height || 800 } : sampleSize(row.slug);
}

/** Mobile size, measured from the R2 object (D1 stores only the desktop size). */
export async function mobileSize(env: Env, row: CaptureRow): Promise<ImageSize | null> {
  return row.r2_key_mobile ? await imageSizeOf(env, row.r2_key_mobile, Date.parse(row.captured_at) || 0) : null;
}

async function shapeCapture(env: Env, row: CaptureRow, review = false) {
  let palette: string[] = [];
  try { palette = JSON.parse(row.palette || "[]"); } catch { palette = []; }
  const mobile = imageMobileUrl(row);
  const desktop = desktopSize(row);
  const mSize = await mobileSize(env, row);
  return {
    id: row.id, slug: row.slug, portal: row.portal, company: row.company,
    url: row.url, brand: row.brand, week: row.week,
    image: imageUrl(row), imageMobile: mobile, hasMobile: !!mobile,
    width: desktop.width, height: desktop.height,
    mobileWidth: mSize?.width ?? null, mobileHeight: mSize?.height ?? null,
    palette, analysis: row.analysis, analysisBy: row.analysis_by,
    status: row.status, sample: !row.r2_key, capturedAt: row.captured_at,
    signedIn: !!row.r2_key && row.r2_key.endsWith(".local.png"),
    // The account plan the capture was taken with (src/plan.ts), for scripts/local-capture/analysis/prepare.mjs.
    plan: isPlan(row.plan) ? row.plan : null,
    // Whitelisted numbers from the private guideline JSON for the Analytics canvas; null when unavailable.
    metrics: captureMetrics(row),
    // Token requests only (reviewCapturesPayload): whether the capture is still held. Public payloads never have held captures.
    ...(review ? { held: !!row.held } : {}),
  };
}

/** Cache-through a JSON payload in KV for `ttl` seconds. */
export async function cached<T>(env: Env, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const scopedKey = `${CACHE_VERSION}:${key}`;
  const hit = await env.CACHE.get(scopedKey, "json");
  if (hit) return hit as T;
  const fresh = await build();
  await env.CACHE.put(scopedKey, JSON.stringify(fresh), { expirationTtl: ttl });
  return fresh;
}

/** Screenshot, portal and week counts (GET /api/stats and the server-rendered homepage). */
export async function statsPayload(env: Env): Promise<{ screenshots: number; portals: number; weeks: number }> {
  return await cached(env, "cache:stats", 300, async () => {
    const [shots, portals, weeks] = await Promise.all([
      // Held captures and the weeks they are in aren't public yet (src/db.ts).
      env.DB.prepare(`SELECT COUNT(*) AS n FROM captures c JOIN portals p ON p.slug = c.slug WHERE c.status='ok' AND p.active=1 AND ${await notHeld(env)}`).first<{ n: number }>(),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM portals WHERE active=1`).first<{ n: number }>(),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM weeks w WHERE ${await weekReleased(env, "w.week")}`).first<{ n: number }>(),
    ]);
    return { screenshots: shots?.n ?? 0, portals: portals?.n ?? 0, weeks: weeks?.n ?? 0 };
  });
}

/** One week's captures with the held ones, uncached (GET /api/captures with the upload token, for redaction review). */
export async function reviewCapturesPayload(env: Env, week: string) {
  const rows = await capturesForWeek(env, week, true);
  const label = (await listWeeks(env, true)).find((w) => w.week === week)?.label ?? weekLabel(week);
  return { week, label, captures: await Promise.all(rows.map((r) => shapeCapture(env, r, true))) };
}

/** One week's public captures (GET /api/captures and the server-rendered homepage). */
export async function capturesPayload(env: Env, week: string) {
  return await cached(env, `cache:captures:${week}`, 300, async () => {
    const rows = await capturesForWeek(env, week);
    const weeks = await listWeeks(env);
    const label = weeks.find((w) => w.week === week)?.label ?? week;
    return { week, label, captures: await Promise.all(rows.map((r) => shapeCapture(env, r))) };
  });
}

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/health") return json({ ok: true, ts: Date.now() });

  if (path === "/api/portals") {
    const data = await cached(env, "cache:portals", 300, async () => {
      const ps = await listPortals(env);
      return ps.map((p) => ({ slug: p.slug, name: p.name, company: p.company, url: p.url, brand: p.brand }));
    });
    return json({ portals: data });
  }

  if (path === "/api/weeks") {
    // The upload token also lists weeks that still have held captures (scripts/local-capture/analysis/prepare.mjs).
    if (await hasUploadToken(request, env)) return json({ weeks: await listWeeks(env, true) }, 200, PRIVATE);
    const data = await cached(env, "cache:weeks", 300, async () => await listWeeks(env));
    return json({ weeks: data });
  }

  if (path === "/api/stats") return json(await statsPayload(env));

  if (path === "/api/captures") {
    const requested = url.searchParams.get("week");
    // With the upload token: held captures too, each with `held`, for /redact-week, /release-week and prepare.mjs.
    if (await hasUploadToken(request, env)) {
      const week = requested ?? (await latestWeek(env, true));
      if (!week) return json({ week: null, label: null, captures: [] }, 200, PRIVATE);
      return json(await reviewCapturesPayload(env, week), 200, PRIVATE);
    }
    const week = requested ?? (await latestWeek(env));
    if (!week) return json({ week: null, label: null, captures: [] });
    return json(await capturesPayload(env, week));
  }

  // Release a week's held captures once they are redacted (the /release-week command). Token-gated.
  // ?slug= releases one portal only. Clears the KV caches so every page shows them at once.
  const release = /^\/api\/weeks\/(\d{4}-\d{2}-\d{2})\/release$/.exec(path);
  if (release && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    if (!(await hasHeldColumn(env))) return json({ error: "captures.held is missing: run migration 0011 first" }, 409);
    const week = release[1];
    const slug = url.searchParams.get("slug");
    if (slug !== null && !/^[a-z0-9-]+$/.test(slug)) return json({ error: "bad slug" }, 400);
    const result = await releaseWeek(env, week, slug);
    await invalidate(env, week);
    return json({ ok: true, week, slug, ...result, latestWeek: await latestWeek(env) }, 200, PRIVATE);
  }

  // Manual snapshots uploaded from the UI: latest 6 per portal.
  if (path === "/api/manual" && request.method === "GET") {
    const slug = url.searchParams.get("slug") || "";
    if (!slug) return json({ error: "slug required" }, 400);
    const portal = await getPortal(env, slug);
    if (!portal) return json({ error: "unknown slug: " + slug }, 404);
    const rows = await env.DB.prepare(
      `SELECT id, slug, portal, device, description, r2_key, images, created_at
       FROM manual_shots WHERE slug=? ORDER BY created_at DESC LIMIT 60`
    ).bind(slug).all<{ id: string; slug: string; portal: string; device: string; description: string; r2_key: string; images: string | null; created_at: string }>();
    return json({
      slug,
      portal: portal.name,
      shots: await Promise.all((rows.results || []).map(async (r) => {
        const v = Date.parse(r.created_at) || 0;
        let keys: string[] = [];
        if (r.images) { try { const p = JSON.parse(r.images); if (Array.isArray(p)) keys = p.filter((k) => typeof k === "string"); } catch { /* ignore */ } }
        if (!keys.length && r.r2_key) keys = [r.r2_key];
        const images = keys.map((k) => `/img/${k}?v=${v}`);
        const sizes = await Promise.all(keys.map((k) => imageSizeOf(env, k, v)));
        return {
          id: r.id,
          slug: r.slug,
          portal: r.portal,
          device: r.device,
          description: r.description || "",
          image: images[0] || "",
          images,
          sizes,
          imageKeys: keys,
          createdAt: r.created_at,
        };
      })),
    });
  }

  // All manual snapshots across every portal — read-only, powers homepage search.
  if (path === "/api/manual/all" && request.method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT m.id, m.slug, m.portal, p.company AS company, m.device, m.description, m.r2_key, m.images, m.created_at
       FROM manual_shots m
       LEFT JOIN portals p ON p.slug = m.slug
       ORDER BY m.created_at DESC LIMIT 1000`
    ).all<{ id: string; slug: string; portal: string; company: string | null; device: string; description: string; r2_key: string; images: string | null; created_at: string }>();
    return json({
      shots: await Promise.all((rows.results || []).map(async (r) => {
        const v = Date.parse(r.created_at) || 0;
        let keys: string[] = [];
        if (r.images) { try { const p = JSON.parse(r.images); if (Array.isArray(p)) keys = p.filter((k) => typeof k === "string"); } catch { /* ignore */ } }
        if (!keys.length && r.r2_key) keys = [r.r2_key];
        const images = keys.map((k) => `/img/${k}?v=${v}`);
        const sizes = await Promise.all(keys.map((k) => imageSizeOf(env, k, v)));
        return {
          id: r.id,
          slug: r.slug,
          portal: r.portal,
          company: r.company || "",
          device: r.device,
          description: r.description || "",
          image: images[0] || "",
          images,
          sizes,
          imageKeys: keys,
          createdAt: r.created_at,
        };
      })),
    });
  }

  // Admin upload for one-off observations (token-gated, form-data).
  if (path === "/api/manual/upload" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const form = await request.formData();
    const slug = String(form.get("slug") || "");
    const device = String(form.get("device") || "desktop") === "mobile" ? "mobile" : "desktop";
    const description = String(form.get("description") || "").trim().slice(0, 220);
    const files = form.getAll("image").filter((f): f is File => f instanceof File);
    if (!slug || !files.length) return json({ error: "slug and image file required" }, 400);
    if (files.length > 5) return json({ error: "up to 5 images per card" }, 400);
    const portal = await getPortal(env, slug);
    if (!portal) return json({ error: "unknown slug: " + slug }, 400);

    const now = new Date().toISOString();
    const id = `${slug}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const keys: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) return json({ error: "image file required" }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length < 100) return json({ error: "image too small" }, 400);
      if (bytes.length > 12 * 1024 * 1024) return json({ error: "image too large (max 12MB)" }, 400);
      const r2Key = `manual/${slug}/${id}-${i}.${device}.${extFromType(file.type)}`;
      await env.SHOTS.put(r2Key, bytes, { httpMetadata: { contentType: file.type || "image/png" } });
      keys.push(r2Key);
    }
    await env.DB.prepare(
      `INSERT INTO manual_shots (id, slug, portal, device, description, r2_key, images, created_at) VALUES (?,?,?,?,?,?,?,?)`
    ).bind(id, slug, portal.name, device, description, keys[0], JSON.stringify(keys), now).run();
    const v = Date.parse(now);
    return json({ ok: true, id, slug, portal: portal.name, device, description, images: keys.map((k) => `/img/${k}?v=${v}`), createdAt: now });
  }

  // Admin edit of a manual snapshot (token-gated, form-data): description,
  // delete existing images (via the "keep" list), and/or add new images.
  if (path === "/api/manual/edit" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const form = await request.formData();
    const id = String(form.get("id") || "");
    if (!id) return json({ error: "id required" }, 400);
    const existing = await env.DB.prepare(
      `SELECT id, slug, device, r2_key, images FROM manual_shots WHERE id=?`
    ).bind(id).first<{ id: string; slug: string; device: string; r2_key: string; images: string | null }>();
    if (!existing) return json({ error: "unknown snapshot: " + id }, 404);

    const description = String(form.get("description") ?? "").trim().slice(0, 220);

    // Current keys for this snapshot.
    let currentKeys: string[] = [];
    if (existing.images) { try { const p = JSON.parse(existing.images); if (Array.isArray(p)) currentKeys = p.filter((k) => typeof k === "string"); } catch { /* ignore */ } }
    if (!currentKeys.length && existing.r2_key) currentKeys = [existing.r2_key];

    // Keys the client wants to keep (default: all current).
    let keep = currentKeys;
    const keepRaw = form.get("keep");
    if (typeof keepRaw === "string") {
      try { const p = JSON.parse(keepRaw); if (Array.isArray(p)) keep = currentKeys.filter((k) => p.includes(k)); } catch { /* ignore */ }
    }
    const removed = currentKeys.filter((k) => !keep.includes(k));

    // New images to add.
    const files = form.getAll("image").filter((f): f is File => f instanceof File);
    if (keep.length + files.length > 5) return json({ error: "up to 5 images per card" }, 400);
    if (keep.length + files.length < 1) return json({ error: "a card needs at least one image" }, 400);

    const addedKeys: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) return json({ error: "image file required" }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length < 100) return json({ error: "image too small" }, 400);
      if (bytes.length > 12 * 1024 * 1024) return json({ error: "image too large (max 12MB)" }, 400);
      const r2Key = `manual/${existing.slug}/${id}-add${Date.now()}-${i}.${existing.device}.${extFromType(file.type)}`;
      await env.SHOTS.put(r2Key, bytes, { httpMetadata: { contentType: file.type || "image/png" } });
      addedKeys.push(r2Key);
    }

    const nextKeys = [...keep, ...addedKeys];
    await env.DB.prepare(
      `UPDATE manual_shots SET description=?, r2_key=?, images=? WHERE id=?`
    ).bind(description, nextKeys[0], JSON.stringify(nextKeys), id).run();

    // Removed images stay in R2 (CLAUDE.md "Screenshot safety": never delete a capture). GET /img/ stops serving them
    // because no manual_shots row lists them any more (isListedManualImage in src/db.ts).
    const v = Date.now();
    return json({ ok: true, id, description, images: nextKeys.map((k) => `/img/${k}?v=${v}`), unlisted: removed });
  }
  // Notes feed (stored in the insights table), posted with scripts/local-capture/post-note.mjs.
  // The site's Notes view was retired on 2026-10-18 (the nav links to /changelog instead, and #notes links redirect
  // there). These endpoints, the insights table and the R2 insights/ images are kept for the archived notes.
  if (path === "/api/insights" && request.method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT id, title, description, images, created_at FROM insights ORDER BY created_at DESC LIMIT 80`
    ).all<{ id: string; title: string; description: string; images: string | null; created_at: string }>();
    return json({
      insights: await Promise.all((rows.results || []).map(async (r) => {
        let keys: string[] = [];
        if (r.images) { try { const p = JSON.parse(r.images); if (Array.isArray(p)) keys = p.filter((k) => typeof k === "string"); } catch { /* ignore */ } }
        const v = Date.parse(r.created_at) || 0;
        return {
          id: r.id,
          title: r.title,
          description: r.description || "",
          images: keys.map((k) => `/img/${k}?v=${v}`),
          sizes: await Promise.all(keys.map((k) => imageSizeOf(env, k, v))),
          createdAt: r.created_at,
        };
      })),
    });
  }

  if (path === "/api/insights/upload" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const form = await request.formData();
    const title = String(form.get("title") || "").trim().slice(0, 120);
    const description = String(form.get("description") || "").trim().slice(0, 260);
    const files = form.getAll("image").filter((f): f is File => f instanceof File);
    if (!title) return json({ error: "title required" }, 400);
    if (files.length > 5) return json({ error: "up to 5 images" }, 400);

    const now = new Date().toISOString();
    const id = `insight-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const keys: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) return json({ error: "image file required" }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length < 100) return json({ error: "image too small" }, 400);
      if (bytes.length > 12 * 1024 * 1024) return json({ error: "image too large (max 12MB)" }, 400);
      const r2Key = `insights/${id}-${i}.${extFromType(file.type)}`;
      await env.SHOTS.put(r2Key, bytes, { httpMetadata: { contentType: file.type || "image/png" } });
      keys.push(r2Key);
    }
    await env.DB.prepare(
      `INSERT INTO insights (id, title, description, images, created_at) VALUES (?,?,?,?,?)`
    ).bind(id, title, description, JSON.stringify(keys), now).run();
    return json({ ok: true, id, title, description, images: keys.map((k) => `/img/${k}?v=${Date.parse(now)}`), createdAt: now });
  }

  // Download every screenshot for a week as a single ZIP (the "download all" button).
  // ?device=mobile zips the mobile shots instead of desktop.
  if (path === "/api/collection.zip") {
    const requested = url.searchParams.get("week");
    const device = url.searchParams.get("device") === "mobile" ? "mobile" : "desktop";
    const week = requested ?? (await latestWeek(env));
    if (!week) return new Response("no captures yet", { status: 404 });
    const rows = await capturesForWeek(env, week);
    const keyOf = (r: CaptureRow) => (device === "mobile" ? r.r2_key_mobile : r.r2_key);
    const shots = rows.filter((r) => keyOf(r) && r.status === "ok");
    if (!shots.length) return new Response(`no ${device} screenshots for this week`, { status: 404 });

    // Fetch each screenshot from R2 in parallel.
    const files: Record<string, Uint8Array> = {};
    await Promise.all(
      shots.map(async (r) => {
        const obj = await env.SHOTS.get(keyOf(r) as string);
        if (obj) files[`${r.slug}.png`] = new Uint8Array(await obj.arrayBuffer());
      })
    );
    if (!Object.keys(files).length) return new Response("screenshots not found in storage", { status: 404 });

    // level 0 = store: PNGs are already compressed, so skip re-compression (fast, low CPU).
    const zipped = zipSync(files, { level: 0 });
    const body = zipped.slice().buffer;
    const suffix = device === "mobile" ? "-mobile" : "";
    return new Response(body, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="ai-portals-${week}${suffix}.zip"`,
        "cache-control": "no-store",
      },
    });
  }

  // Admin: one-time Meta license acceptance for the vision model. It calls Workers AI and writes KV: token-gated.
  if (path === "/api/ai/agree" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    try {
      const r = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", { prompt: "agree" });
      await env.CACHE.put("ai:agreed", "1", { expirationTtl: 60 * 60 * 24 * 365 });
      return json({ agreed: true, result: r });
    } catch (e) {
      console.error("[api] /api/ai/agree failed:", e);
      return json({ agreed: false, error: "server error" }, 500);
    }
  }

  // Admin: re-run capture for specific portal(s) only (e.g. ones that failed).
  // Local upload: a screenshot taken on YOUR machine (real login, residential IP) is stored
  // through the same R2 -> D1 pipeline as cloud captures. Token-gated.
  if (path === "/api/upload" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const body = await request
      .json<{ slug?: string; week?: string; imageBase64?: string; variant?: string; plan?: unknown }>()
      .catch(() => ({} as { slug?: string; week?: string; imageBase64?: string; variant?: string; plan?: unknown }));
    if (!body.slug || !body.imageBase64) return json({ error: "slug and imageBase64 required" }, 400);
    // The account plan from scripts/local-capture/config.mjs (src/plan.ts); optional for older scripts.
    if (body.plan !== undefined && !isPlan(body.plan)) return json({ error: `plan must be one of ${PLANS.join(", ")}` }, 400);

    const portal = await getPortal(env, body.slug);
    if (!portal) return json({ error: "unknown slug: " + body.slug }, 400);

    const variant = body.variant === "mobile" ? "mobile" : "desktop";
    const week = body.week ?? isoMonday(new Date());
    const b64 = body.imageBase64.replace(/^data:image\/png;base64,/, "");
    let png: Uint8Array;
    try {
      const bin = atob(b64);
      png = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
    } catch {
      return json({ error: "invalid base64 image" }, 400);
    }
    if (png.length < 100) return json({ error: "image too small" }, 400);

    await storeCapture(env, week, portal, png, "local", variant, isPlan(body.plan) ? body.plan : null);
    return json({ ok: true, slug: body.slug, week, variant, bytes: png.length, plan: isPlan(body.plan) ? body.plan : null });
  }

  // Guideline analysis produced locally (scripts/local-capture/analysis/publish.mjs). Token-gated.
  // Stores the plain-English summary publicly and the full JSON privately.
  if (path === "/api/analysis" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const body = await request
      .json<{ slug?: string; week?: string; analysis?: unknown }>()
      .catch(() => ({} as { slug?: string; week?: string; analysis?: unknown }));
    if (!body.slug || !body.week || body.analysis === undefined) return json({ error: "slug, week and analysis required" }, 400);

    const id = `${body.slug}-${body.week}`;
    const row = await env.DB.prepare(`SELECT id FROM captures WHERE id = ?`).bind(id).first<{ id: string }>();
    if (!row) return json({ error: `no capture for ${body.slug} week ${body.week}` }, 404);

    const reason = validateAnalysis(body.analysis, body.slug, body.week);
    if (reason) return json({ error: reason }, 400);

    const a = body.analysis as { status: string; summary?: string; guideline_version: string };
    const ok = a.status === "ok";
    await updateCaptureAnalysis(env, id, {
      analysis: ok ? (a.summary as string) : "",
      analysis_by: ok ? `guideline-v${a.guideline_version}` : "not_analyzable",
      analysis_json: JSON.stringify(body.analysis),
      analysis_version: a.guideline_version,
    });
    await invalidate(env, body.week);
    return json({ ok: true, slug: body.slug, week: body.week, status: a.status });
  }

  // An approved before/after visual (scripts/local-capture/analysis/publish.mjs --visual, src/visuals.ts). Token-gated;
  // refused while either week's capture is held, and before migration 0012.
  if (path === "/api/visual" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    const body = await request.json<VisualUpload>().catch(() => ({} as VisualUpload));
    const r = await storeVisual(env, body);
    return json(r.body, r.status);
  }

  // Stored guideline JSON for one capture, for local comparison with the previous week. Token-gated.
  if (path === "/api/analysis" && request.method === "GET") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;

    const slug = url.searchParams.get("slug") || "";
    const week = url.searchParams.get("week") || "";
    if (!slug || !week) return json({ error: "slug and week required" }, 400);
    const row = await env.DB.prepare(
      `SELECT analysis_json, analysis_version FROM captures WHERE id = ?`
    ).bind(`${slug}-${week}`).first<{ analysis_json: string | null; analysis_version: string | null }>();
    if (!row) return json({ error: `no capture for ${slug} week ${week}` }, 404);
    let analysis: unknown = null;
    if (row.analysis_json) { try { analysis = JSON.parse(row.analysis_json); } catch { analysis = null; } }
    return json({ slug, week, analysis_version: row.analysis_version, analysis });
  }

  // Token check only: says whether the token is valid and nothing about the server's secrets (cloud captures no
  // longer use any per-portal secrets).
  if (path === "/api/auth/status") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    return json({ ok: true }, 200, PRIVATE);
  }

  // Captures start Browser Rendering and write R2 and D1: token-gated, like every other write.
  if (path === "/api/capture/portal" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    const body = await request
      .json<{ week?: string; slug?: string; slugs?: string[] }>()
      .catch(() => ({} as { week?: string; slug?: string; slugs?: string[] }));
    const week = body.week ?? isoMonday(new Date());
    const requested = body.slugs ?? (body.slug ? [body.slug] : []);
    if (!requested.length) return json({ error: "provide slug or slugs[]" }, 400);
    const portals = await listPortals(env);
    const valid = new Set(portals.map((p) => p.slug));
    const slugs = requested.filter((s) => valid.has(s));
    const unknown = requested.filter((s) => !valid.has(s));
    if (!slugs.length) return json({ error: "no valid slugs", unknown }, 400);
    // Reuse the Queue consumer -> Browser Rendering + R2 + D1 + retries.
    await env.CAPTURE_QUEUE.sendBatch(slugs.map((slug) => ({ body: { week, slug } })));
    return json({ enqueued: true, week, slugs, unknown });
  }

  // Admin: manually trigger a capture run for the current (or supplied) week.
  if (path === "/api/capture/run" && request.method === "POST") {
    const authError = await requireUploadToken(request, env);
    if (authError) return authError;
    const body = await request
      .json<{ week?: string; label?: string }>()
      .catch(() => ({} as { week?: string; label?: string }));
    const week = body.week ?? isoMonday(new Date());
    const label = body.label ?? weekLabel(week);
    const instance = await env.CAPTURE_WORKFLOW.create({ params: { week, label } });
    return json({ started: true, week, label, instanceId: instance.id });
  }

  return json({ error: "not_found" }, 404);
}

/**
 * A well-formed R2 key for GET /img/: letters, digits, ".", "_", "-" and "/" only, starting with a letter or digit,
 * no empty or "."/".." segments, at most 512 characters. Every key the site writes (shots/, manual/, insights/,
 * visuals/) fits.
 */
export function isWellFormedImageKey(key: string): boolean {
  if (!key || key.length > 512) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(key)) return false;
  return key.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

const notFound = () => new Response("not found", { status: 404 });

/** Stream a screenshot straight out of R2. */
export async function handleImage(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  let key: string;
  try {
    key = decodeURIComponent(url.pathname.replace(/^\/img\//, ""));
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (!isWellFormedImageKey(key)) return new Response("bad request", { status: 400 });
  // Archived copies of replaced screenshots (putKeepingOld) are private: never served, not even with the token.
  if (key.startsWith(ARCHIVE_PREFIX)) return notFound();
  // A before/after visual is served only while both of its captures are public (src/visuals.ts), even with the token.
  if (key.startsWith(VISUAL_PREFIX) && !(await isServableVisual(env, key))) return notFound();
  // A manual snapshot image is served only while a manual_shots row still lists it (removed images stay in R2).
  if (key.startsWith("manual/") && !(await isListedManualImage(env, key))) return notFound();
  // A capture screenshot is served only when a capture row uses it: publicly when a released (not held) row does,
  // with the upload token when only held rows do (waiting for redaction), never when no row does.
  let held = false;
  if (key.startsWith("shots/")) {
    const vis = await shotVisibility(env, key);
    if (vis === "none") return notFound();
    held = vis === "held";
    if (held && !(await hasUploadToken(request, env))) return notFound();
  }
  const obj = await env.SHOTS.get(key);
  if (!obj) return notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", held ? "private, no-store" : "public, max-age=86400");
  return new Response(obj.body, { headers });
}

// ---------- date helpers ----------
export function isoMonday(d: Date): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay(); // 0 Sun .. 6 Sat
  const diff = (day === 0 ? -6 : 1) - day; // shift to Monday
  date.setUTCDate(date.getUTCDate() + diff);
  return date.toISOString().slice(0, 10);
}
export function weekLabel(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  const m = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `Week of ${m} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
