// Abuse limits for the voice guide (src/voice.ts). Decided 2026-12-27:
// - a question is cut to 500 characters on the server, before it is saved, logged or sent to the model;
// - one connection may ask 30 questions, at least 2 seconds apart;
// - one visitor (IP address) may ask 10 questions and open 10 voice connections a minute: Cloudflare's Rate Limiting
//   binding (VOICE_QUESTIONS, VOICE_CONNECTIONS in wrangler.jsonc) keeps those counters, this site stores nothing;
// - a call lasts at most 5 minutes, then the server ends it.

export const VOICE_LIMITS = {
  maxQuestionChars: 500,
  questionsPerConnection: 30,
  minGapMs: 2000,
  callMs: 5 * 60 * 1000,
} as const;

/** Refusal messages, shown in the voice panel's error line. */
export const LIMIT_MESSAGES = {
  connection: "You've reached the question limit for this conversation. Reload the page to start a new one.",
  tooFast: "Please wait a moment before asking another question.",
  visitor: "You've asked a lot of questions in the last minute. Please wait a minute and try again.",
  call: "Calls are limited to 5 minutes. Start a new call to keep talking.",
} as const;

/** Set by the Worker on the voice WebSocket request: a hash of the visitor's IP address, the rate limit key. */
export const VOICE_RATE_KEY_HEADER = "x-voice-rate-key";

/** The question with spaces trimmed, cut to VOICE_LIMITS.maxQuestionChars. */
export function capQuestion(text: string): string {
  return text.trim().slice(0, VOICE_LIMITS.maxQuestionChars).trim();
}

/** Per-connection counters, kept in the connection's state (in memory with the WebSocket, gone when it closes). */
export interface QuestionQuota {
  questions: number;
  lastAt: number;
}

/**
 * Whether one more question fits this connection's quota at `now`, and the counters after it. A refused question
 * leaves the counters as they were.
 */
export function admitByConnection(q: QuestionQuota, now: number): { ok: true; next: QuestionQuota } | { ok: false; reason: keyof typeof LIMIT_MESSAGES } {
  if (q.questions >= VOICE_LIMITS.questionsPerConnection) return { ok: false, reason: "connection" };
  if (q.questions > 0 && now - q.lastAt < VOICE_LIMITS.minGapMs) return { ok: false, reason: "tooFast" };
  return { ok: true, next: { questions: q.questions + 1, lastAt: now } };
}

/** SHA-256 of the visitor's IP address (hex, first 32 characters): the rate limit key, never saved. */
export async function rateKeyFor(request: Request): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`voice:${ip}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** The voice request as forwarded to the Durable Object: a client-sent rate key is dropped and the Worker's set. */
export async function withVoiceRateKey(request: Request): Promise<Request> {
  const headers = new Headers(request.headers);
  headers.set(VOICE_RATE_KEY_HEADER, await rateKeyFor(request));
  return new Request(request, { headers });
}
