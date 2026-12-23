// Christmas-week snow on the homepage hero (the orange .dh panel). The Worker adds this script only in the snow's week
// (src/snow.ts SNOW_SEASON); on localhost, ?snow=1 and ?snow=0 force it on and off.
//
// - One canvas, the panel's first child: behind the title, the copy, the card row and the pause button, clipped by the
//   panel's rounded corners, aria-hidden and never in the pointer's way. It fades in over 1.5s; it is absolutely
//   positioned, so nothing moves.
// - Soft round dots in --hero-paper (radius 0.5-4px, opacity 0.25-0.85) fall the panel's height in 15-35s with a
//   slight sideways sway, then come back in at the top at a new x. About 90 on a 1240 x 600 panel, by area; 36 when
//   the panel is under 560px wide.
// - The mouse moving over the panel, or a finger dragged across it, pushes the dots near it the way it moves; they
//   glide, slow down within about a second and fall as before. Listeners are passive: scrolling, links, card hover and
//   the pause button work as before.
// - The hero's pause button freezes and resumes it. With reduced motion there is no canvas, also when the setting
//   changes while the page is open. The loop stops while the tab is hidden or the panel is off screen.
// - It starts once the page has loaded and the browser is idle. If anything here fails, the canvas goes and the hero
//   is as it was. The panel's data-snow says "running", "paused", "stopped" or "off".
(() => {
  const panel = document.querySelector(".dh");
  if (!panel || typeof HTMLCanvasElement === "undefined") return;

  const REF_AREA = 1240 * 600, REF_COUNT = 90;
  const PHONE = { below: 560, count: 36, radius: 90 };
  const PUSH_RADIUS = 120;
  const R = [0.5, 4], ALPHA = [0.25, 0.85], FALL_SECONDS = [15, 35];
  const SWAY = [4, 14]; // px/s, side to side
  const PUSH = 0.9; // share of the pointer's speed handed to a dot right under it
  const MAX_PUSH = 260; // px/s: a pushed dot is never faster than this
  const GLIDE = 0.25; // s: the push loses 63% of its speed in this time, so it is gone within about a second
  const MAX_STEP = 1 / 30; // s: the longest step between two frames
  const FADE_MS = 1500;

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const pause = panel.querySelector(".dh-pause");
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);

  let canvas = null, ctx = null, sprite = null;
  let w = 0, h = 0, ratio = 1;
  let dots = [];
  let frame = 0, last = 0;
  let onScreen = false, frozen = false, started = false;

  // The pause button: the hero's own script (public/diagonal-header.js) pauses the slideshow and swaps the label;
  // this one follows along. Listening from the start, so a click before the snow begins still counts.
  pause?.addEventListener("click", () => {
    frozen = !frozen;
    // Without a slideshow (no screenshots) the hero's script isn't running, so the label is ours to change.
    if (!panel.classList.contains("is-live")) {
      pause.setAttribute("aria-label", frozen ? pause.dataset.playLabel || "Play the animation" : pause.dataset.pauseLabel || "Pause the animation");
      pause.querySelector("path")?.setAttribute("d", frozen ? "M4 2l10 6-10 6z" : "M3 2h4v12H3zM9 2h4v12H9z");
    }
    update();
  });

  // ---- Dots ----
  const wanted = () => (w < PHONE.below ? PHONE.count : Math.max(PHONE.count, Math.round(REF_COUNT * (w * h) / REF_AREA)));
  function dot(y) {
    // Smaller dots more often than big ones.
    const size = Math.random() ** 1.6;
    return {
      x: Math.random() * w, y,
      r: R[0] + size * (R[1] - R[0]),
      alpha: rand(ALPHA[0], ALPHA[1]),
      fall: rand(FALL_SECONDS[0], FALL_SECONDS[1]), // seconds to fall the panel's height
      sway: rand(SWAY[0], SWAY[1]) * (Math.random() < 0.5 ? -1 : 1),
      swayRate: rand(0.15, 0.45), // radians per second
      phase: Math.random() * Math.PI * 2,
      vx: 0, vy: 0, // the push, px/s
    };
  }
  /** Fit the dots to the panel's size: move them with it, then add or drop dots. Never starts the snow over. */
  function resize() {
    const r = panel.getBoundingClientRect();
    const nw = Math.round(r.width), nh = Math.round(r.height);
    if (!nw || !nh) return false;
    const nr = Math.min(devicePixelRatio || 1, 2);
    if (nw === w && nh === h && nr === ratio) return true;
    if (w && h) for (const d of dots) { d.x *= nw / w; d.y *= nh / h; }
    w = nw; h = nh; ratio = nr;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const n = wanted();
    while (dots.length < n) dots.push(dot(Math.random() * h));
    dots.length = n;
    draw();
    return true;
  }

  /** One soft dot in --hero-paper, drawn once and scaled for every dot: solid to 55% of its radius, then fading out. */
  function makeSprite() {
    const size = 64, c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d"), paper = getComputedStyle(panel).getPropertyValue("--hero-paper").trim() || "#fff8ec";
    g.fillStyle = paper;
    g.fillRect(0, 0, size, size);
    // Keep the paper only under a soft round mask, so the edge fades in the paper's colour, never grey.
    const mask = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    mask.addColorStop(0, "#000");
    mask.addColorStop(0.55, "#000");
    mask.addColorStop(1, "rgba(0,0,0,0)");
    g.globalCompositeOperation = "destination-in";
    g.fillStyle = mask;
    g.fillRect(0, 0, size, size);
    return c;
  }
  /** The sprite's diameter for a dot of radius r: its edge reads as solid to about 75% of its radius. */
  const SPRITE_SCALE = 2 / 0.75;

  // ---- The pointer ----
  // The last place it was, in the panel's pixels, and when; null after it leaves or a touch ends.
  let prev = null;
  function pushFrom(clientX, clientY) {
    const r = panel.getBoundingClientRect(), now = performance.now();
    const p = { x: clientX - r.left, y: clientY - r.top, t: now };
    const before = prev;
    prev = p;
    // Paused or stopped: the dots stay where they are.
    if (!before || panel.dataset.snow !== "running") return;
    const dt = Math.max((now - before.t) / 1000, 1 / 120);
    const mx = p.x - before.x, my = p.y - before.y, dist = Math.hypot(mx, my);
    if (dist < 0.5 || dt > 0.25) return;
    const speed = Math.min(dist / dt, 1600);
    const ux = mx / dist, uy = my / dist;
    const radius = w < PHONE.below ? PHONE.radius : PUSH_RADIUS;
    for (const d of dots) {
      const dx = d.x - p.x, dy = d.y - p.y, gap = Math.hypot(dx, dy);
      if (gap >= radius) continue;
      // Stronger near the pointer; mostly the way it moves, a little away from it.
      const near = (1 - gap / radius) ** 2;
      const ox = gap > 0.01 ? dx / gap : ux, oy = gap > 0.01 ? dy / gap : uy;
      let ax = ux * 0.75 + ox * 0.25, ay = uy * 0.75 + oy * 0.25;
      const n = Math.hypot(ax, ay) || 1;
      ax /= n; ay /= n;
      // Raise the dot's push towards the pointer's (never add up past it), then cap it.
      const target = speed * PUSH * near;
      const along = d.vx * ax + d.vy * ay;
      if (along < target) { d.vx += ax * (target - along); d.vy += ay * (target - along); }
      const s = Math.hypot(d.vx, d.vy);
      if (s > MAX_PUSH) { d.vx *= MAX_PUSH / s; d.vy *= MAX_PUSH / s; }
    }
  }
  const opts = { passive: true };
  // Mouse and pen through pointer events; fingers through touch events, which keep coming while the page scrolls
  // (pointer events stop with a pointercancel as soon as the browser takes the gesture).
  panel.addEventListener("pointermove", (e) => { if (e.pointerType !== "touch") pushFrom(e.clientX, e.clientY); }, opts);
  panel.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") prev = null; }, opts);
  panel.addEventListener("touchstart", (e) => { const t = e.touches[0]; prev = null; if (t) pushFrom(t.clientX, t.clientY); }, opts);
  panel.addEventListener("touchmove", (e) => { const t = e.touches[0]; if (t) pushFrom(t.clientX, t.clientY); }, opts);
  panel.addEventListener("touchend", () => { prev = null; }, opts);
  panel.addEventListener("touchcancel", () => { prev = null; }, opts);

  // ---- The loop ----
  function step(dt, t) {
    const decay = Math.exp(-dt / GLIDE);
    for (const d of dots) {
      const sway = d.sway * Math.sin(t * d.swayRate + d.phase);
      d.x += (sway + d.vx) * dt;
      d.y += (h / d.fall + d.vy) * dt;
      d.vx *= decay; d.vy *= decay;
      if (Math.abs(d.vx) < 0.5) d.vx = 0;
      if (Math.abs(d.vy) < 0.5) d.vy = 0;
      const m = d.r * 2;
      if (d.y > h + m) { Object.assign(d, dot(-m)); continue; } // back in at the top, somewhere new
      if (d.y < -m - 40) d.y = -m - 40; // a push upwards doesn't carry it far off the top
      if (d.x < -m) d.x += w + m * 2;
      else if (d.x > w + m) d.x -= w + m * 2;
    }
  }
  function draw() {
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const d of dots) {
      // The sprite's solid core is 55% of its radius; scale it so that core is the dot's radius.
      const s = d.r * SPRITE_SCALE;
      ctx.globalAlpha = d.alpha;
      ctx.drawImage(sprite, d.x - s / 2, d.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }
  function tick(now) {
    frame = 0;
    try {
      const dt = last ? Math.min((now - last) / 1000, MAX_STEP) : 0;
      last = now;
      step(dt, now / 1000);
      draw();
    } catch (err) { fail(err); return; }
    frame = requestAnimationFrame(tick);
  }

  /** Run the loop only when there is something to see; the canvas exists only without reduced motion. */
  function update() {
    if (!started) return;
    if (reduced.matches) { remove(); panel.dataset.snow = "off"; return; }
    if (!canvas && !create()) return;
    const state = frozen ? "paused" : !onScreen || document.hidden ? "stopped" : "running";
    panel.dataset.snow = state;
    if (state === "running" && !frame) { last = 0; frame = requestAnimationFrame(tick); }
    if (state !== "running" && frame) { cancelAnimationFrame(frame); frame = 0; }
  }

  function create() {
    try {
      canvas = document.createElement("canvas");
      canvas.className = "dh-snow";
      canvas.setAttribute("aria-hidden", "true");
      // Behind the frame (the next sibling, painted after it), inside the panel's rounded corners (overflow:hidden).
      canvas.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;display:block;pointer-events:none;opacity:0;transition:opacity ${FADE_MS}ms ease`;
      // Read-only, for the browser tests (tests/unit/snow-browser.test.ts).
      Object.defineProperty(canvas, "dots", { get: () => dots });
      ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      sprite ??= makeSprite();
      panel.prepend(canvas);
      w = h = 0;
      if (!resize()) { remove(); return false; }
      // The next frame, so the fade starts from the canvas's first paint.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (canvas) canvas.style.opacity = "1"; }));
      return true;
    } catch (err) { fail(err); return false; }
  }
  function remove() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    canvas?.remove();
    canvas = ctx = null;
    dots = [];
    w = h = 0;
  }
  function fail(err) {
    console.warn("snow stopped:", err);
    started = false;
    remove();
    delete panel.dataset.snow;
  }

  function start() {
    if (started) return;
    started = true;
    try {
      reduced.addEventListener("change", update);
      document.addEventListener("visibilitychange", update);
      new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; update(); }).observe(panel);
      new ResizeObserver(() => { if (canvas) { try { resize(); } catch (err) { fail(err); } } }).observe(panel);
      update();
    } catch (err) { fail(err); }
  }
  const idle = () => (window.requestIdleCallback ? requestIdleCallback(start, { timeout: 2000 }) : setTimeout(start, 200));
  if (document.readyState === "complete") idle();
  else addEventListener("load", idle, { once: true });
})();
