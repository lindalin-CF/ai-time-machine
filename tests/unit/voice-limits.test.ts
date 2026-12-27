import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// The voice guide's limits (src/voice-limits.ts, src/voice.ts): 500-character questions, 30 per connection 2 seconds
// apart, 10 questions and 10 connections a minute per visitor, 5-minute calls.

// A stand-in for the @cloudflare/voice mixin: like the real one, it installs its own onMessage in the constructor and
// "saves" every text_message it receives (here: records it), so a question the limits refuse must never reach it.
const saved: { connection: string; message: string }[] = [];
vi.mock('agents', () => ({ Agent: class { constructor(public ctx: unknown, public env: unknown) {} }, getAgentByName: vi.fn(), routeAgentRequest: vi.fn(async () => new Response('agent')) }));
vi.mock('@cloudflare/voice', () => ({
  withVoice: (Base: new (...a: unknown[]) => object) => class extends Base {
    constructor(...a: unknown[]) {
      super(...a);
      (this as unknown as { onMessage: unknown }).onMessage = (connection: { id: string }, message: string) => { saved.push({ connection: connection.id, message }); };
    }
  },
  WorkersAIFluxSTT: class {},
  WorkersAITTS: class {},
}));
vi.mock('ai', () => ({ streamText: vi.fn() }));
vi.mock('workers-ai-provider', () => ({ createWorkersAI: vi.fn() }));
vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {}, DurableObject: class {} }));

const { PortalVoiceAgent } = await import('../../src/voice');
const { VOICE_LIMITS, LIMIT_MESSAGES, capQuestion, admitByConnection, rateKeyFor, withVoiceRateKey, VOICE_RATE_KEY_HEADER } = await import('../../src/voice-limits');
const { default: worker } = await import('../../src/index');
const { makeEnv } = await import('./fake-env');

type Sent = { type: string; message?: string; status?: string };
function conn(id = 'c1') {
  const sent: Sent[] = [];
  const c = {
    id, state: null as unknown,
    setState(s: unknown) { c.state = s; },
    send(m: string) { sent.push(JSON.parse(m)); },
  };
  return { c, sent };
}
function agent(limiter: { limit: (o: { key: string }) => Promise<{ success: boolean }> } | undefined = { limit: async () => ({ success: true }) }) {
  const env = { AI: {}, VOICE_QUESTIONS: limiter };
  const a = new PortalVoiceAgent({} as never, env as never) as unknown as {
    onMessage: (c: unknown, m: string) => Promise<void>;
    onConnect: (c: unknown, ctx: unknown) => void;
    afterTranscribe: (t: string, c: unknown) => Promise<string | null>;
    onCallStart: (c: unknown) => void;
    onCallEnd: (c: unknown) => void;
  };
  return a;
}
const connect = (a: ReturnType<typeof agent>, c: ReturnType<typeof conn>['c'], rateKey = 'k1') =>
  a.onConnect(c, { request: new Request('https://x/', { headers: { [VOICE_RATE_KEY_HEADER]: rateKey } }) });
const typed = (text: string) => JSON.stringify({ type: 'text_message', text });

beforeEach(() => { saved.length = 0; vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 27, 12)); });
afterEach(() => { vi.useRealTimers(); });

describe('the limits', () => {
  it('are the agreed numbers', () => {
    expect(VOICE_LIMITS).toEqual({ maxQuestionChars: 500, questionsPerConnection: 30, minGapMs: 2000, callMs: 300_000 });
    const w = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8').replace(/\s+/g, '');
    expect(w).toContain('{"name":"VOICE_QUESTIONS","namespace_id":"1001","simple":{"limit":10,"period":60}}');
    expect(w).toContain('{"name":"VOICE_CONNECTIONS","namespace_id":"1002","simple":{"limit":10,"period":60}}');
  });

  it('capQuestion trims and cuts to 500 characters', () => {
    expect(capQuestion('  hi  ')).toBe('hi');
    expect(capQuestion('a'.repeat(900))).toHaveLength(500);
  });

  it('admitByConnection: 30 questions, 2 seconds apart', () => {
    let q = { questions: 0, lastAt: 0 };
    for (let i = 0; i < 30; i++) {
      const r = admitByConnection(q, 10_000 + i * 2000);
      expect(r.ok, `question ${i + 1}`).toBe(true);
      if (r.ok) q = r.next;
    }
    expect(admitByConnection(q, 1e9)).toEqual({ ok: false, reason: 'connection' });
    expect(admitByConnection({ questions: 1, lastAt: 5000 }, 6999)).toEqual({ ok: false, reason: 'tooFast' });
    expect(admitByConnection({ questions: 1, lastAt: 5000 }, 7000).ok).toBe(true);
  });
});

describe('typed questions', () => {
  it('a long question is cut to 500 characters before the voice mixin saves it', async () => {
    const a = agent(); const { c } = conn(); connect(a, c);
    await a.onMessage(c, typed('x'.repeat(800)));
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0].message).text).toHaveLength(500);
  });

  it('the 31st question on a connection is refused and never saved', async () => {
    const a = agent(); const { c, sent } = conn(); connect(a, c);
    for (let i = 0; i < 30; i++) { await a.onMessage(c, typed(`q${i}`)); vi.advanceTimersByTime(2000); }
    expect(saved).toHaveLength(30);
    await a.onMessage(c, typed('one more'));
    expect(saved).toHaveLength(30);
    expect(sent).toContainEqual({ type: 'error', message: LIMIT_MESSAGES.connection });
  });

  it('a question less than 2 seconds after the last is refused', async () => {
    const a = agent(); const { c, sent } = conn(); connect(a, c);
    await a.onMessage(c, typed('first'));
    vi.advanceTimersByTime(1500);
    await a.onMessage(c, typed('second'));
    expect(saved.map((s) => JSON.parse(s.message).text)).toEqual(['first']);
    expect(sent).toContainEqual({ type: 'error', message: LIMIT_MESSAGES.tooFast });
  });

  it('the per-visitor limiter is asked with the rate key, and a refusal is never saved', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const a = agent({ limit }); const { c, sent } = conn(); connect(a, c, 'visitor-hash');
    await a.onMessage(c, typed('hello'));
    expect(limit).toHaveBeenCalledWith({ key: 'visitor-hash' });
    expect(saved).toHaveLength(0);
    expect(sent).toContainEqual({ type: 'error', message: LIMIT_MESSAGES.visitor });
    // A refused question doesn't use up the connection's quota.
    expect((c.state as { questions: number }).questions).toBe(0);
  });

  it('other messages pass straight through', async () => {
    const a = agent(); const { c } = conn(); connect(a, c);
    await a.onMessage(c, JSON.stringify({ type: 'start_call' }));
    await a.onMessage(c, 'not json text_message');
    expect(saved.map((s) => s.message)).toEqual([JSON.stringify({ type: 'start_call' }), 'not json text_message']);
  });
});

describe('spoken questions', () => {
  it('afterTranscribe cuts a transcript and refuses one over the limit (null: not saved, not answered)', async () => {
    const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
    const a = agent({ limit }); const { c } = conn(); connect(a, c);
    expect(await a.afterTranscribe('y'.repeat(700), c)).toHaveLength(500);
    vi.advanceTimersByTime(2000);
    expect(await a.afterTranscribe('again', c)).toBeNull();
  });
});

describe('calls', () => {
  it('a call ends after 5 minutes: the page is told and the server ends the call', async () => {
    const a = agent(); const { c, sent } = conn(); connect(a, c);
    a.onCallStart(c);
    vi.advanceTimersByTime(VOICE_LIMITS.callMs - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    await vi.runAllTimersAsync();
    expect(sent).toContainEqual({ type: 'call_limit', message: LIMIT_MESSAGES.call });
    expect(saved.map((s) => s.message)).toContain(JSON.stringify({ type: 'end_call' }));
  });

  it('a call that ends earlier clears its timer', async () => {
    const a = agent(); const { c, sent } = conn(); connect(a, c);
    a.onCallStart(c);
    a.onCallEnd(c);
    vi.advanceTimersByTime(VOICE_LIMITS.callMs * 2);
    expect(sent).toEqual([]);
  });

  it('public/voice.js stops the microphone on call_limit and limits the text box to 500 characters', () => {
    const js = readFileSync(new URL('../../public/voice.js', import.meta.url), 'utf8');
    expect(js).toMatch(/msg\.type !== "call_limit"[\s\S]{0,80}if \(inCall\) endCall\(\)/);
    expect(js).toContain('maxlength="500"');
  });
});

describe('the Worker', () => {
  const ROOM = '0b6f3c2e-8f1a-4c3d-9e2b-7a5d4c3b2a19';
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const wsReq = (extra: Record<string, string> = {}) => new Request(`https://ai-portal-library.dev/agents/portal-voice-agent/${ROOM}`, {
    headers: { upgrade: 'websocket', origin: 'https://ai-portal-library.dev', 'cf-connecting-ip': '203.0.113.7', ...extra },
  });

  it('answers 429 after 10 new connections a minute from one visitor', async () => {
    const t = makeEnv();
    const limit = vi.fn(async () => ({ success: false }));
    const res = await worker.fetch!(wsReq() as never, { ...t.env, VOICE_CONNECTIONS: { limit } } as never, ctx);
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: await rateKeyFor(wsReq()) });
  });

  it('the rate key is a hash of the IP address, and a client-sent one is replaced', async () => {
    const key = await rateKeyFor(wsReq());
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toContain('203.0.113.7');
    const forwarded = await withVoiceRateKey(wsReq({ [VOICE_RATE_KEY_HEADER]: 'forged' }));
    expect(forwarded.headers.get(VOICE_RATE_KEY_HEADER)).toBe(key);
  });
});

describe('privacy page', () => {
  it('describes the limits and the IP address handling', async () => {
    const { handlePrivacy, PRIVACY_UPDATED_DATE } = await import('../../src/portal-page');
    const html = await (await handlePrivacy(new Request('https://ai-portal-library.dev/privacy'))).text();
    expect(html).toContain('questions are cut to 500 characters, a conversation can have up to 30 questions, and a call ends after 5 minutes');
    expect(html).toContain('up to 10 questions and open up to 10 connections a minute');
    expect(html).toContain('This site doesn&#39;t save your IP address.');
    expect(PRIVACY_UPDATED_DATE).toBe('2026-12-27');
  });
});
