/// <reference types="@cloudflare/workers-types" />

// Weekly capture job passed through the Queue.
export interface CaptureJob {
  week: string;   // ISO Monday, e.g. "2026-08-03"
  slug: string;   // portal slug
}

export interface Env {
  // Static assets (the KUMO gallery front-end)
  ASSETS: Fetcher;
  // D1 — capture / portal / week metadata
  DB: D1Database;
  // R2 — screenshot PNG bytes
  SHOTS: R2Bucket;
  // KV — cached API responses + latest-week pointer
  CACHE: KVNamespace;
  // Workers AI — vision analysis
  AI: Ai;
  // Browser Rendering — headless Chromium
  BROWSER: Fetcher;
  // Queue producer — fan-out per-portal jobs
  CAPTURE_QUEUE: Queue<CaptureJob>;
  // Workflow — durable weekly orchestration
  CAPTURE_WORKFLOW: Workflow;
  // Durable Object — voice agent, one instance per browser-tab room (src/voice-room.ts)
  PortalVoiceAgent: DurableObjectNamespace<import("./voice").PortalVoiceAgent>;
  // Rate Limiting (src/voice-limits.ts): voice questions and new voice connections per visitor, per minute
  VOICE_QUESTIONS?: RateLimit;
  VOICE_CONNECTIONS?: RateLimit;
  // Secret: bearer token that authorizes POST /api/upload (local screenshot uploads)
  UPLOAD_TOKEN?: string;
}

export interface PortalRow {
  slug: string;
  name: string;
  company: string;
  url: string;
  brand: string;
  wait_for: number;
  full_page: number;
  active: number;
  sort_order: number;
}

export interface CaptureRow {
  id: string;
  week: string;
  slug: string;
  portal: string;
  company: string;
  url: string;
  brand: string;
  r2_key: string | null;
  r2_key_mobile: string | null;
  width: number;
  height: number;
  palette: string;      // JSON string
  analysis: string;
  analysis_by: string;
  analysis_json: string | null;     // full guideline JSON; never exposed publicly
  analysis_version: string | null;
  analysis_published_at?: string | null;
  /** Account plan of the capture (src/plan.ts); null before migration 0010 or when unknown. */
  plan?: string | null;
  /** Plan of the same portal's previous successful capture (selected with PREVIOUS_PLAN in src/db.ts). */
  previous_plan?: string | null;
  /** 1 while a local upload waits for redaction (migration 0011): never shown publicly until POST /api/weeks/<week>/release. */
  held?: number | null;
  status: string;
  captured_at: string;
}
