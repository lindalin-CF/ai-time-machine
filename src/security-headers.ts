// Security headers for every response: the Worker's own (withSecurityHeaders in src/index.ts) and the static files,
// which Cloudflare serves without running the Worker (public/_headers, kept identical by tests/unit/security-headers.test.ts).
//
// The content security policy starts as Report-Only (CSP_REPORT_ONLY): browsers log what it would block in the
// console but block nothing. frame-ancestors has no effect in a Report-Only policy, so it is also sent in a small
// enforced Content-Security-Policy, with X-Frame-Options for older browsers.

/** Everything the pages load: our own files, GA, Clarity, Cloudflare Web Analytics, the voice guide, inline scripts. */
export const CSP_REPORT_ONLY = [
  "default-src 'self'",
  // Inline scripts: the theme and view bootstraps, the lightbox loader and the changelog script. blob: is the voice
  // guide's audio worklet (public/vendor/voice-client.js).
  "script-src 'self' 'unsafe-inline' blob: https://www.googletagmanager.com https://www.clarity.ms https://scripts.clarity.ms https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.googletagmanager.com https://*.google-analytics.com https://*.clarity.ms https://c.bing.com",
  // Fonts are self-hosted (public/fonts).
  "font-src 'self'",
  // 'self' also covers the voice guide's WebSocket to the same host (wss:// on the site, ws:// on localhost).
  "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.clarity.ms https://cloudflareinsights.com",
  "media-src 'self' blob: mediastream:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Headers set on every response. Names are lower case, as Headers reports them. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  // Enforced: no site may put these pages in a frame.
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  // One year, no includeSubDomains and no preload.
  "strict-transport-security": "max-age=31536000",
  // The voice guide asks for the microphone on our own pages only; everything else is off.
  "permissions-policy": "microphone=(self), camera=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), display-capture=()",
  "content-security-policy-report-only": CSP_REPORT_ONLY,
};

/**
 * The response with SECURITY_HEADERS set. A WebSocket upgrade (101) is returned as it is: its headers are fixed by the
 * runtime and it carries no page. Headers already on the response with the same name are replaced.
 */
export function withSecurityHeaders(response: Response): Response {
  if (response.status === 101 || (response as Response & { webSocket?: unknown }).webSocket) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** public/_headers: the same headers for every static file. */
export function headersFile(): string {
  const lines = Object.entries(SECURITY_HEADERS).map(([name, value]) => `  ${name}: ${value}`);
  return [
    "# Generated from src/security-headers.ts (SECURITY_HEADERS); tests/unit/security-headers.test.ts keeps them equal.",
    "/*",
    ...lines,
    "",
  ].join("\n");
}
