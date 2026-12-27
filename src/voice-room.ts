import { CANONICAL_HOST, WWW_HOST } from "./host";

// Voice rooms: each browser tab talks to its own PortalVoiceAgent instance, named by a random
// UUID that public/voice.js keeps in sessionStorage. One Durable Object per room name means one
// message table per tab, so visitors never share history or model context.

/** How long a room keeps its messages after the last one: 24 hours. */
export const VOICE_RETENTION_MS = 24 * 60 * 60 * 1000;

const ROOM_PATH = /^\/agents\/portal-voice-agent\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * True for a voice agent URL whose room is a random (v4) UUID. Anything else, including the
 * old shared "default" room, is refused before it reaches a Durable Object.
 */
export function isVoiceRoomPath(pathname: string): boolean {
  return ROOM_PATH.test(pathname);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether a voice request's Origin is one of our own pages: the site (ai-portal-library.dev, www too), the host the
 * request itself was sent to (the workers.dev copy), or localhost on any port for `wrangler dev`. A WebSocket upgrade
 * must carry such an Origin (browsers always send one); any other request is refused only when it names another site.
 */
export function isAllowedVoiceOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const upgrade = (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
  if (!origin) return !upgrade;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  if (LOCAL_HOSTS.has(o.hostname)) return o.protocol === "http:" || o.protocol === "https:";
  if (o.protocol !== "https:") return false;
  const own = new URL(request.url).hostname;
  return o.hostname === CANONICAL_HOST || o.hostname === WWW_HOST || o.hostname === own;
}
