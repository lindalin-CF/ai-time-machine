// Voice agent for the AI Surface Library.
//
// Wraps the base `Agent` with the @cloudflare/voice pipeline: Workers AI does
// speech-to-text (Flux) and text-to-speech (Aura-1). `onTurn()` answers with an
// LLM (GPT-OSS) grounded in published analyses only (src/voice-context.ts), so it
// can handle free-form questions ("compare ChatGPT and Claude", "what changed
// this week?") while still only using real captured data.
//
// Model choice follows the internal Voice Agents benchmark: Flux STT +
// GPT-OSS + Aura-1 TTS was the lowest-latency, most-reliable pipeline. The
// library dataset is small, so we stuff it into the prompt (one streaming call,
// no tool round-trips) for the fastest possible time-to-first-audio.

import { Agent, getAgentByName, type Connection, type ConnectionContext } from "agents";
import {
  withVoice,
  WorkersAIFluxSTT,
  WorkersAITTS,
  type VoiceTurnContext,
} from "@cloudflare/voice";
import { streamText } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import type { Env } from "./types";
import { listPortals, publishedCaptures } from "./db";
import { cached } from "./api";
import { buildVoiceContext, capPageLinks, fluxWithKeyterms, stripMarkdown, voiceSystemPrompt } from "./voice-context";
import { VOICE_RETENTION_MS } from "./voice-room";
import { QUESTION_LOG_HEADER, logQuestion } from "./question-log";
import { LIMIT_MESSAGES, VOICE_LIMITS, VOICE_RATE_KEY_HEADER, admitByConnection, capQuestion, type QuestionQuota } from "./voice-limits";

/** What each connection keeps in its state (with the WebSocket, gone when it closes). */
type VoiceConnState = QuestionQuota & { logQuestions: boolean; rateKey: string };

const VoiceAgent = withVoice(Agent);

// Fastest reliable text model per the internal benchmark.
const LLM_MODEL = "@cf/openai/gpt-oss-120b";

export class PortalVoiceAgent extends VoiceAgent<Env> {
  // Flux with every portal name and site term boosted (see fluxWithKeyterms for why not the keyterms option).
  transcriber = new WorkersAIFluxSTT(fluxWithKeyterms(this.env));
  tts = new WorkersAITTS(this.env.AI);

  /** Spoken questions waiting for their onTurn(), by connection; anything else reaching onTurn() was typed. */
  private spokenTurns = new Map<string, string>();

  /** The 5-minute call timers, by connection (src/voice-limits.ts). */
  private callTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Typed questions: the voice mixin saves a text_message before any hook runs, so the limits wrap its message
    // handler. A question over a limit is never saved, logged or sent to the model; a long one is cut first.
    const inner = this.onMessage.bind(this);
    this.onMessage = async (connection: Connection, message: Parameters<typeof inner>[1]) => {
      if (typeof message === "string" && message.includes("text_message")) {
        let parsed: { type?: unknown; text?: unknown } | null = null;
        try { parsed = JSON.parse(message); } catch { /* not JSON: the mixin passes it on */ }
        if (parsed?.type === "text_message" && typeof parsed.text === "string") {
          const text = capQuestion(parsed.text);
          if (!text) return;
          if (!(await this.admitQuestion(connection))) return;
          return inner(connection, JSON.stringify({ ...parsed, text }));
        }
      }
      return inner(connection, message);
    };
  }

  /**
   * The Worker sets x-question-log: 1 on the WebSocket request only when analytics are allowed for
   * this visitor (src/question-log.ts), and x-voice-rate-key to a hash of the IP address (src/voice-limits.ts).
   * Kept on the connection, so it survives hibernation; it goes away when the connection closes.
   */
  onConnect(connection: Connection, ctx: ConnectionContext) {
    const state: VoiceConnState = {
      logQuestions: ctx.request.headers.get(QUESTION_LOG_HEADER) === "1",
      rateKey: ctx.request.headers.get(VOICE_RATE_KEY_HEADER) ?? "",
      questions: 0,
      lastAt: 0,
    };
    connection.setState(state);
  }

  async afterTranscribe(transcript: string, connection: Connection): Promise<string | null> {
    const text = capQuestion(transcript);
    if (!text || !(await this.admitQuestion(connection))) return null;
    this.spokenTurns.set(connection.id, text);
    return text;
  }

  /**
   * Whether one more question is allowed: this connection's quota (30 questions, 2 seconds apart), then the visitor's
   * (10 a minute, Cloudflare Rate Limiting). A refused question gets an error message and changes no counter.
   */
  private async admitQuestion(connection: Connection): Promise<boolean> {
    const state = (connection.state ?? {}) as Partial<VoiceConnState>;
    const byConn = admitByConnection({ questions: state.questions ?? 0, lastAt: state.lastAt ?? 0 }, Date.now());
    if (!byConn.ok) return this.refuse(connection, LIMIT_MESSAGES[byConn.reason]);
    const limiter = this.env.VOICE_QUESTIONS;
    if (limiter) {
      const { success } = await limiter.limit({ key: state.rateKey || connection.id });
      if (!success) return this.refuse(connection, LIMIT_MESSAGES.visitor);
    }
    connection.setState({ ...state, ...byConn.next });
    return true;
  }

  private refuse(connection: Connection, message: string): false {
    connection.send(JSON.stringify({ type: "error", message }));
    connection.send(JSON.stringify({ type: "status", status: this.callTimers.has(connection.id) ? "listening" : "idle" }));
    return false;
  }

  /** A call ends after VOICE_LIMITS.callMs: the page is told (public/voice.js stops the microphone) and the server ends it. */
  onCallStart(connection: Connection) {
    this.clearCallTimer(connection.id);
    this.callTimers.set(connection.id, setTimeout(() => {
      this.callTimers.delete(connection.id);
      try { connection.send(JSON.stringify({ type: "call_limit", message: LIMIT_MESSAGES.call })); } catch { /* closed */ }
      void Promise.resolve(this.onMessage(connection, JSON.stringify({ type: "end_call" })))
        .catch((err) => console.error("[PortalVoiceAgent] ending a call at the limit failed:", err));
    }, VOICE_LIMITS.callMs));
  }

  onCallEnd(connection: Connection) {
    this.clearCallTimer(connection.id);
  }

  private clearCallTimer(id: string) {
    const t = this.callTimers.get(id);
    if (t) clearTimeout(t);
    this.callTimers.delete(id);
  }

  async onTurn(transcript: string, context: VoiceTurnContext) {
    await this.scheduleExpiry();
    const spoken = this.spokenTurns.get(context.connection.id) === transcript;
    this.spokenTurns.delete(context.connection.id);
    // The question only (never the answer or audio), scrubbed; see src/question-log.ts.
    const allowed = (context.connection.state as { logQuestions?: boolean } | null)?.logQuestions === true;
    this.ctx.waitUntil(
      logQuestion(this.env, allowed, transcript, spoken ? "voice" : "typed")
        .catch((err) => console.error("[PortalVoiceAgent] question log failed:", err)),
    );
    const workersai = createWorkersAI({ binding: this.env.AI });
    // Spoken answers are read aloud, so their context has no page paths to read out.
    const system = voiceSystemPrompt(await this.buildLibraryContext(spoken), spoken);

    const history = context.messages.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));

    const result = streamText({
      model: workersai(LLM_MODEL),
      system,
      messages: [...history, { role: "user" as const, content: transcript }],
      // GPT-OSS spends part of its output budget on hidden reasoning. With the default budget, answers
      // over the full library data stopped mid-sentence, so set the budget and keep reasoning low:
      // the answers are short lookups in the data.
      maxOutputTokens: 1500,
      providerOptions: { "workers-ai": { reasoning_effort: "low" } },
      maxRetries: 1,
      abortSignal: context.signal,
      onError: (e) => console.error("[PortalVoiceAgent] LLM stream error:", e),
    });

    // Return the AI SDK `fullStream` (not `textStream`): @cloudflare/voice reads
    // the typed parts and speaks ONLY `text-delta` chunks, so GPT-OSS's reasoning
    // tokens are never sent to TTS. It also avoids the textStream chunk-joining bug.
    // Markdown is stripped before it is spoken or shown (it was read aloud as "star star").
    // Typed answers keep at most three links on their "Pages:" line; spoken answers have none.
    const plain = stripMarkdown(result.fullStream);
    return spoken ? plain : capPageLinks(plain);
  }

  /**
   * Retention: a room's messages are deleted 24 hours after its last message. One pending
   * expireMessages schedule per room; when it fires early (newer messages arrived) it re-arms.
   */
  private async scheduleExpiry(): Promise<void> {
    const pending = await this.listSchedules();
    if (pending.some((s) => s.callback === "expireMessages")) return;
    await this.schedule(new Date(Date.now() + VOICE_RETENTION_MS), "expireMessages");
  }

  async expireMessages(): Promise<void> {
    const table = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'cf_voice_messages'`;
    if (!table[0]?.n) return;
    const newest = this.sql<{ t: number | null }>`SELECT MAX(timestamp) AS t FROM cf_voice_messages`[0]?.t;
    if (newest == null) return;
    const due = newest + VOICE_RETENTION_MS;
    // A minute of slack: the answer is saved a few seconds after the question that armed the schedule.
    if (Date.now() >= due - 60_000) {
      this.sql`DELETE FROM cf_voice_messages`;
      return;
    }
    await this.schedule(new Date(due), "expireMessages");
  }

  /**
   * The library data for the prompt (src/voice-context.ts), cached in KV like the other cached
   * responses and cleared with them when an analysis is published (invalidate() in src/capture.ts).
   */
  private async buildLibraryContext(spoken: boolean): Promise<string> {
    return await cached(this.env, `cache:voice-context:${spoken ? "spoken" : "typed"}`, 300, async () => {
      const [portals, published] = await Promise.all([listPortals(this.env), publishedCaptures(this.env)]);
      return buildVoiceContext(portals, published, { links: !spoken, log: (msg) => console.warn(msg) });
    });
  }
}

const LEGACY_ROOM_FLAG = "voice:legacy-room-expired";

/**
 * Before per-tab rooms, every visitor shared the room "default". The Worker no longer routes to it,
 * so apply the same 24-hour retention to it once: its messages are deleted now, or 24 hours after
 * its last message if that is sooner than a day ago.
 */
export async function expireLegacyRoom(env: Env): Promise<void> {
  if (await env.CACHE.get(LEGACY_ROOM_FLAG)) return;
  const stub = await getAgentByName(env.PortalVoiceAgent, "default");
  await stub.expireMessages();
  await env.CACHE.put(LEGACY_ROOM_FLAG, "1");
}
