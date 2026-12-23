// Christmas-week snow on the homepage hero (public/snow.js draws it). The Worker adds the script tag only inside
// SNOW_SEASON, so outside it the page loads nothing extra and the snow stops by itself, with no deploy.

/** The snow's week, both days included, in Taipei time (SNOW_TIME_ZONE). The only place the dates live. */
export const SNOW_SEASON = { from: "2026-12-21", to: "2026-12-27" } as const;
export const SNOW_TIME_ZONE = "Asia/Taipei";

/** The tag handleHomepage adds after the hero's own script. */
export const SNOW_SCRIPT = '<script src="/snow.js" defer></script>';

/** "YYYY-MM-DD" of `now` in Taipei. */
export function taipeiDate(now: Date): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: SNOW_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Does this homepage request get the snow? Inside SNOW_SEASON, yes. For previews on localhost only, ?snow=1 forces it
 * on and ?snow=0 off; anywhere else the parameter is ignored.
 */
export function snowOn(url: URL, now: Date = new Date()): boolean {
  if (LOCAL_HOSTS.has(url.hostname)) {
    const force = url.searchParams.get("snow");
    if (force === "1") return true;
    if (force === "0") return false;
  }
  const day = taipeiDate(now);
  return day >= SNOW_SEASON.from && day <= SNOW_SEASON.to;
}
