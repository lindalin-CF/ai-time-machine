import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// No cron starts a capture: every week is captured locally, held, redacted, then released (CLAUDE.md,
// "Weekly order"). The only cron left is the daily question-log cleanup (QUESTION_LOG_CRON).

// src/index.ts pulls in Cloudflare-only modules; stand them in so scheduled() can run under Node.
vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {}, DurableObject: class {} }));
vi.mock('agents', () => ({ routeAgentRequest: vi.fn(), Agent: class {} }));
vi.mock('../../src/voice', () => ({ PortalVoiceAgent: class {}, expireLegacyRoom: vi.fn() }));
vi.mock('../../src/capture', () => ({ capturePortal: vi.fn() }));
vi.mock('../../src/question-log', async (orig) => ({
  ...(await orig<typeof import('../../src/question-log')>()),
  purgeOldQuestions: vi.fn(async () => undefined),
}));

const { default: worker } = await import('../../src/index');
const { capturePortal } = await import('../../src/capture');
const { QUESTION_LOG_CRON, purgeOldQuestions } = await import('../../src/question-log');

const ROOT = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
/** triggers.crons from a wrangler config (JSONC: comments and trailing commas stripped). */
const crons = (path: string): string[] => {
  const json = read(path).replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(json).triggers.crons;
};

/** Run scheduled() for one cron with every capture entry point spied on. */
async function runCron(cron: string) {
  const env = {
    CAPTURE_WORKFLOW: { create: vi.fn(async () => ({ id: 'x' })) },
    CAPTURE_QUEUE: { send: vi.fn(), sendBatch: vi.fn() },
    BROWSER: { fetch: vi.fn() },
  };
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waited.push(p), passThroughOnException: () => {} };
  vi.mocked(capturePortal).mockClear();
  vi.mocked(purgeOldQuestions).mockClear();
  await worker.scheduled!({ cron, scheduledTime: Date.UTC(2026, 11, 28, 9), noRetry() {} } as never, env as never, ctx as never);
  await Promise.all(waited);
  return env;
}

const expectNoCapture = (env: Awaited<ReturnType<typeof runCron>>) => {
  expect(env.CAPTURE_WORKFLOW.create).not.toHaveBeenCalled();
  expect(env.CAPTURE_QUEUE.send).not.toHaveBeenCalled();
  expect(env.CAPTURE_QUEUE.sendBatch).not.toHaveBeenCalled();
  expect(env.BROWSER.fetch).not.toHaveBeenCalled();
  expect(capturePortal).not.toHaveBeenCalled();
};

describe('no cron starts a capture', () => {
  it('both wrangler configs list only the daily question-log cron', () => {
    for (const f of ['wrangler.jsonc', 'wrangler.dev.jsonc']) expect(crons(f), f).toEqual([QUESTION_LOG_CRON]);
  });

  it('every configured cron runs without starting a capture', async () => {
    for (const cron of new Set([...crons('wrangler.jsonc'), ...crons('wrangler.dev.jsonc')])) {
      expectNoCapture(await runCron(cron));
    }
  });

  it('the old Monday cron and any other unknown cron do nothing at all', async () => {
    for (const cron of ['0 9 * * 1', '* * * * *', '']) {
      expectNoCapture(await runCron(cron));
      expect(purgeOldQuestions, cron).not.toHaveBeenCalled();
    }
  });

  it('the question-log cron still runs the cleanup', async () => {
    await runCron(QUESTION_LOG_CRON);
    expect(purgeOldQuestions).toHaveBeenCalledTimes(1);
  });

  it('the weekly capture code and its pause window are gone from src/index.ts', () => {
    const index = read('src/index.ts');
    for (const s of ['CAPTURE_WORKFLOW', 'PAUSE_FROM', 'PAUSE_UNTIL', 'isoMonday', '0 9 * * 1']) expect(index, s).not.toContain(s);
  });
});
