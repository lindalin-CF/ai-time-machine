// Renders the 1200x630 link-preview image (public/og-image-v<n>.png) from the homepage's diagonal header.
//
//   node og-image.mjs <output.png> [homepage URL] [screenshots,portals,weeks]
//
// The page is rendered with prefers-reduced-motion: reduce, so the card row is still (the Worker's first state: one
// week lifted and black, its screenshot in the viewer; public/diagonal-header.js) and there is no pause button. The
// homepage must come from a Worker with data (the card row is rendered by it, src/hero.ts). The hero panel (1240 x 600
// at the 1440px wide page) is cropped with 40px of the cream page each side, at the 1200:630 shape, and scaled to 1200
// wide. The stats are the live site's (https://ai-portal-library.dev/api/stats); they fall back to the argument
// (default: the original image's numbers) when the site can't be reached. Never write straight over an existing file.
import fs from "node:fs";
import puppeteer from "puppeteer";

const [out, url = "http://localhost:8787/", statsArg = "64,15,4"] = process.argv.slice(2);
if (!out) { console.error("usage: node og-image.mjs <output.png> [homepage URL] [screenshots,portals,weeks]"); process.exit(1); }
if (fs.existsSync(out)) { console.error(`refusing to overwrite ${out}`); process.exit(1); }

const LIVE = "https://ai-portal-library.dev";
const live = async (path) => {
  try {
    const r = await fetch(LIVE + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
const liveStats = await live("/api/stats");
const [screenshots, portals, weeks] = liveStats ? [liveStats.screenshots, liveStats.portals, liveStats.weeks].map(String) : statsArg.split(",");
console.log(`stats ${screenshots}, ${portals}, ${weeks} (${liveStats ? "live" : "argument"})`);

// Software rendering, so the image comes out the same on every machine.
const browser = await puppeteer.launch({ args: ["--disable-gpu"] });
try {
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.setViewport({ width: 1440, height: 1200 }); // the panel is 1240px wide from a 1400px wide page
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelector(".dh")?.dataset.slideshow === "still", { timeout: 15_000 });
  const frame = await page.evaluate(async ({ screenshots, portals, weeks }) => {
    await document.fonts.ready;
    const set = (k, v) => { document.querySelector(`[data-stat="${k}"]`).textContent = v; };
    set("screenshots", screenshots); set("portals", portals); set("weeks", weeks);
    // The crop reaches above and below the hero: hide the top bar and what follows the hero, without moving anything.
    for (const el of document.querySelectorAll(".topbar, #galleryView > :not(.hero)")) el.style.visibility = "hidden";
    // The viewer's screenshot is an SVG <image>: wait for it to be decoded.
    const shot = document.querySelector(".dh-viewer image")?.getAttribute("href");
    if (shot) await Object.assign(new Image(), { src: shot }).decode().catch(() => {});
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // one extra frame after the edits
    const r = document.querySelector(".dh").getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
  }, { screenshots, portals, weeks });

  // The panel and 40px of page each side make the crop's width; its height is the 1200:630 shape, centred on the panel.
  const cropW = Math.round(frame.width + 80), cropH = Math.round(cropW * 630 / 1200);
  const clip = { x: frame.x - (cropW - frame.width) / 2, y: frame.y - (cropH - frame.height) / 2, width: cropW, height: cropH };
  const crop = await page.screenshot({ clip, encoding: "base64" });

  await page.setViewport({ width: 1200, height: 630 });
  await page.setContent(`<!doctype html><html><body style="margin:0;width:1200px;height:630px;background:#e7dfd4">
    <img src="data:image/png;base64,${crop}" style="position:absolute;left:0;top:0;width:1200px;height:630px" />
  </body></html>`, { waitUntil: "load" });
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
}
