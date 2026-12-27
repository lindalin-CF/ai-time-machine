import { routeAgentRequest } from "agents";
import type { Env, CaptureJob } from "./types";
import { handleApi, handleImage } from "./api";
import { capturePortal } from "./capture";
import { handlePortalPage, handleSitemap, handleFeed, handleHowWeAnalyze, handlePrivacy, handleChanges, handleLicense, handleChangelog } from "./portal-page";
import { handleLlmsTxt, handleLlmsFullTxt } from "./aeo";
import { handleComparePage } from "./compare-page";
import { handleWeeks } from "./week-page";
import { handleHomepage } from "./homepage";
import { handleFacts } from "./facts-page";
import { isVoiceRoomPath, isAllowedVoiceOrigin } from "./voice-room";
import { expireLegacyRoom } from "./voice";
import { QUESTION_LOG_CRON, purgeOldQuestions, withQuestionLogPermission } from "./question-log";
import { canonicalRedirect, noindexOnWorkersDev } from "./host";
import { withSecurityHeaders } from "./security-headers";
import { rateKeyFor, withVoiceRateKey } from "./voice-limits";

// Export the Workflow class so the runtime can find it (class_name in wrangler.jsonc).
export { CaptureWorkflow } from "./workflow";
// Export the voice Durable Object so the runtime can find it (class_name in wrangler.jsonc).
export { PortalVoiceAgent } from "./voice";

/** The site's routes; fetch() adds the host handling around them. */
async function route(request: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  try {
    // Voice agent WebSocket + control routes (/agents/portal-voice-agent/<name>).
    if (url.pathname.startsWith("/agents/")) {
      // Only per-tab rooms (src/voice-room.ts); a shared room name would mix visitors' conversations.
      if (!isVoiceRoomPath(url.pathname)) return new Response("not found", { status: 404 });
      // Only our own pages (and localhost) may open the voice guide's WebSocket.
      if (!isAllowedVoiceOrigin(request)) return new Response("forbidden", { status: 403 });
      // At most 10 new voice connections a minute per visitor (src/voice-limits.ts; Cloudflare keeps the counter).
      const upgrade = (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
      const rateKey = await rateKeyFor(request);
      if (upgrade && env.VOICE_CONNECTIONS && !(await env.VOICE_CONNECTIONS.limit({ key: rateKey })).success) {
        return new Response("too many voice connections, try again in a minute", { status: 429, headers: { "retry-after": "60" } });
      }
      ctx.waitUntil(expireLegacyRoom(env).catch((err) => console.error("[voice] legacy room expiry failed:", err)));
      // The Durable Object logs questions only when the Worker says analytics are allowed (src/question-log.ts).
      // The rate key (a hash of the IP address) goes with the request for the per-visitor question limit.
      const routed = await routeAgentRequest(await withVoiceRateKey(withQuestionLogPermission(request)), env);
      if (routed) return routed;
    }
    if (url.pathname.startsWith("/api/")) return await handleApi(request, env, ctx);
    if (url.pathname.startsWith("/img/")) return await handleImage(request, env);
    if (url.pathname.startsWith("/portals/")) return await handlePortalPage(request, env);
    if (url.pathname.startsWith("/compare/")) return await handleComparePage(request, env);
    if (url.pathname === "/weeks" || url.pathname.startsWith("/weeks/")) return await handleWeeks(request, env);
    if (url.pathname === "/sitemap.xml") return await handleSitemap(env);
    if (url.pathname === "/feed.xml") return await handleFeed(env);
    if (url.pathname === "/how-we-analyze" || url.pathname === "/how-we-analyze/") return handleHowWeAnalyze(request);
    if (url.pathname === "/privacy" || url.pathname === "/privacy/") return handlePrivacy(request);
    if (url.pathname === "/license" || url.pathname === "/license/") return handleLicense(request);
    if (url.pathname === "/changelog" || url.pathname === "/changelog/") return handleChangelog(request);
    if (url.pathname === "/facts" || url.pathname === "/facts/" || url.pathname === "/facts.md") return await handleFacts(request, env);
    if (url.pathname === "/changes" || url.pathname === "/changes/") return await handleChanges(request, env);
    if (url.pathname === "/llms.txt") return await handleLlmsTxt(request, env);
    if (url.pathname === "/llms-full.txt") return await handleLlmsFullTxt(request, env);
    if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD")) return await handleHomepage(request, env);
  } catch (err) {
    // Details go to the Worker logs only; the visitor gets a generic message.
    console.error(`[route] ${request.method} ${url.pathname} failed:`, err);
    return new Response(JSON.stringify({ error: "server error" }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  // Static assets (KUMO gallery). run_worker_first only routes the paths above here,
  // but keep this fallback so direct navigations still resolve.
  return env.ASSETS.fetch(request);
}

export default {
  // ---- HTTP: API + R2 image streaming; everything else falls through to static assets ----
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // www → the bare domain, before anything else (src/host.ts).
    const redirect = canonicalRedirect(url);
    if (redirect) return withSecurityHeaders(redirect);
    // Security headers on every Worker response, static files served through ASSETS included (src/security-headers.ts).
    return withSecurityHeaders(noindexOnWorkersDev(url, await route(request, url, env, ctx)));
  },

  // ---- Cron: daily question-log retention (03:30 UTC) only. No cron starts a capture: every week is
  // captured locally (scripts/local-capture/capture.mjs), held, redacted, then released. ----
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === QUESTION_LOG_CRON) ctx.waitUntil(purgeOldQuestions(env));
  },

  // ---- Queue: one message == capture one portal for one week ----
  async queue(batch: MessageBatch<CaptureJob>, env: Env): Promise<void> {
    await Promise.all(
      batch.messages.map(async (msg) => {
        try {
          await capturePortal(env, msg.body.week, msg.body.slug);
          msg.ack();
        } catch (err) {
          console.error(`capture failed for ${msg.body.slug} (${msg.body.week}):`, err);
          msg.retry();
        }
      })
    );
  },
} satisfies ExportedHandler<Env, CaptureJob>;
