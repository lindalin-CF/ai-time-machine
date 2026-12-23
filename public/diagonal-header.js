// Homepage hero: the diagonal header's card row (markup from src/hero.ts heroHtml, styles in public/styles.css).
// The Worker renders the first state; this script only changes which week is selected.
//
// - Slideshow: every 2400 ms the next older week, back to the newest after the oldest. It visits only the weeks whose
//   date, on the lifted card, is fully inside the panel, measured from the page's real geometry (so a longer archive
//   or a narrower panel never shows a cut-off date); on a phone-sized panel only cards 3 to 9 of those. Cards wholly
//   outside the panel can't be focused.
// - Hover or focus selects a card at once and holds the slideshow for 4 s. Each card's hit area (.dh-hit) stays still
//   while the cards move, so a lifted card never slides out from under the pointer.
// - The black card, its date and the viewer's screenshot change together: the screenshot is loaded first. Only the
//   next screenshot is loaded ahead.
// - Pause stops and restarts it (and the snow, public/snow.js, in its week). It doesn't advance while the tab is hidden. With reduced motion there is no slideshow
//   (hover and focus still select).
// - It stops (timer cleared) while the hero is off screen, which includes the Library view being hidden; the panel's
//   data-slideshow says "running", "paused", "stopped" or "still".
(() => {
  const panel = document.querySelector(".dh");
  const svg = panel?.querySelector("svg.dh-scene[role]");
  const row = svg?.querySelector(".dh-row");
  const viewer = row?.querySelector(".dh-viewer");
  const image = viewer?.querySelector("image");
  if (!row || !viewer || !image) return;

  // Geometry in SVG units, as in src/hero.ts.
  const CARD_W = 236, CARD_H = 300, STEP = 36, GAP = 40, LIFT = 92;
  const INTERVAL = 2400, HOLD_AFTER_HOVER = 4000;
  // On a phone-sized panel (the layout under 560px, styles.css) the slideshow also keeps to cards 3 to 9, as in the
  // design: every date there fits, but these are the ones that sit well in the window.
  const PHONE = { below: 560, from: 3, to: 9 };
  const SVG = "http://www.w3.org/2000/svg";

  // Newest first (the page paints them oldest first).
  const cards = [...row.querySelectorAll(".dh-week")].reverse();
  const real = cards.map((c) => c.matches("a.dh-week"));
  const moves = cards.map((c) => c.querySelector(".dh-move"));
  const dates = cards.map((c) => c.querySelector("text"));
  const pause = panel.querySelector(".dh-pause");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  let index = cards.findIndex((c) => c.classList.contains("is-on"));
  if (index < 0) return;

  const x = (i, sel) => (i + 1) * STEP + (i >= sel ? GAP : 0);
  /**
   * Card i's hit area when `sel` is selected, in row units: the strip of it that shows behind the cards in front (the
   * viewer for the newest), full height; the selected card also gets its lifted part. It covers the card's resting
   * place too, so the pointer stays on it while it rises.
   */
  function hitPath(i, sel) {
    const front = i === 0 ? CARD_W : x(i - 1, sel) + CARD_W, left = x(i, sel), right = left + CARD_W;
    return i === sel
      ? `M${left} ${-LIFT}H${right}V${CARD_H}H${front}V0H${left}Z`
      : `M${front} 0H${right}V${CARD_H}H${front}Z`;
  }
  const hits = cards.map((c, i) => {
    if (!real[i]) return null;
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("class", "dh-hit");
    c.prepend(p);
    return p;
  });
  panel.classList.add("is-live");

  function draw() {
    cards.forEach((c, i) => {
      const on = i === index;
      moves[i].style.transform = `translate(${x(i, index)}px, ${on ? -LIFT : 0}px)`;
      c.classList.toggle("is-on", on);
      hits[i]?.setAttribute("d", hitPath(i, index));
    });
    viewer.setAttribute("href", cards[index].getAttribute("href"));
    viewer.setAttribute("aria-label", `Open ${cards[index].getAttribute("aria-label")}`);
    svg.dataset.selected = String(index);
  }

  // ---- Which cards the slideshow visits, and which can be focused, from where they really are ----
  let visits = [];
  /** Does the convex polygon `pts` overlap the rectangle `r`? (separating axes) */
  function overlaps(pts, r) {
    const rect = [{ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }, { x: r.left, y: r.bottom }];
    const axes = [{ x: 1, y: 0 }, { x: 0, y: 1 }, ...pts.map((p, k) => { const q = pts[(k + 1) % pts.length]; return { x: q.y - p.y, y: p.x - q.x }; })];
    return axes.every((a) => {
      const span = (ps) => { const d = ps.map((p) => p.x * a.x + p.y * a.y); return [Math.min(...d), Math.max(...d)]; };
      const [a0, a1] = span(pts), [b0, b1] = span(rect);
      return a1 > b0 && b1 > a0;
    });
  }
  function measure() {
    const ctm = row.getScreenCTM(), r = panel.getBoundingClientRect();
    if (!ctm || !r.width) return;
    // A point of card i, lifted and selected, on the screen.
    const at = (i, px, py) => new DOMPoint(x(i, i) + px, py - LIFT).matrixTransform(ctm);
    const inside = (p) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    const phone = r.width < PHONE.below;
    visits = [];
    cards.forEach((c, i) => {
      if (!real[i]) return;
      const b = dates[i].getBBox();
      const dateIn = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].every(([px, py]) => inside(at(i, px, py)));
      if (dateIn && (!phone || (i >= PHONE.from && i <= PHONE.to))) visits.push(i);
      const onPanel = overlaps([[0, 0], [CARD_W, 0], [CARD_W, CARD_H], [0, CARD_H]].map(([px, py]) => at(i, px, py)), r);
      if (onPanel) { c.removeAttribute("tabindex"); c.removeAttribute("aria-hidden"); }
      else { c.setAttribute("tabindex", "-1"); c.setAttribute("aria-hidden", "true"); }
    });
    svg.dataset.visits = visits.join(" ");
  }
  /** The week after `i` in the slideshow: the next older one it visits, or the newest after the oldest. */
  const following = (i) => visits.find((v) => v > i) ?? visits[0];

  // ---- Selecting a week: screenshot first, then the card, the date and the screenshot together ----
  const loaded = new Map([[cards[index].dataset.shot, Promise.resolve(cards[index].dataset.shot)]]);
  function load(i) {
    const url = cards[i].dataset.shot;
    if (!loaded.has(url)) {
      const img = new Image();
      img.src = url;
      loaded.set(url, img.decode().then(() => url, (err) => { loaded.delete(url); throw err; }));
    }
    return loaded.get(url);
  }
  let request = 0, holdUntil = 0;
  async function select(i, byPerson = false) {
    if (byPerson) holdUntil = Date.now() + HOLD_AFTER_HOVER;
    const mine = ++request;
    let url;
    try { url = await load(i); } catch { return; }
    if (mine !== request || i === index) return;
    index = i;
    image.setAttribute("href", url);
    draw();
    preloadNext();
  }
  const preloadNext = () => { if (timer && visits.length > 1) load(following(index)).catch(() => {}); };

  // ---- The slideshow ----
  let timer = 0, paused = false, onScreen = false;
  function play() {
    clearInterval(timer);
    timer = 0;
    panel.dataset.slideshow = reduced.matches ? "still" : paused ? "paused" : !onScreen || document.hidden ? "stopped"
      : visits.length < 2 ? "still" : "running";
    if (panel.dataset.slideshow !== "running") return;
    timer = setInterval(() => {
      if (!document.hidden && Date.now() > holdUntil) select(following(index));
    }, INTERVAL);
    preloadNext();
  }

  cards.forEach((c, i) => {
    if (!real[i]) return;
    c.addEventListener("pointerenter", () => select(i, true));
    c.addEventListener("focus", () => select(i, true));
  });
  pause?.addEventListener("click", () => {
    paused = !paused;
    // The Worker puts both labels on the button (src/hero.ts PAUSE_LABELS): the snow's week names the whole animation.
    pause.setAttribute("aria-label", paused ? pause.dataset.playLabel || "Play the weekly slideshow" : pause.dataset.pauseLabel || "Pause the weekly slideshow");
    pause.querySelector("path").setAttribute("d", paused ? "M4 2l10 6-10 6z" : "M3 2h4v12H3zM9 2h4v12H9z");
    play();
  });
  reduced.addEventListener("change", play);
  document.addEventListener("visibilitychange", play);
  // Off screen, or the Library view hidden (no layout): the timer is cleared until the hero shows again.
  new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; if (onScreen) measure(); play(); }).observe(panel);
  new ResizeObserver(() => { measure(); play(); }).observe(panel);
  // A web font arriving changes the dates' widths.
  document.fonts?.addEventListener?.("loadingdone", () => { measure(); play(); });

  draw();
  measure();
  play();
})();
