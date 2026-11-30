// The System frame: the machine, the process and the log of the demo
// installation. The facts of the system and the plan limits are the
// workspace's (workspace.ts — the same Home reads); this file holds what
// the screen shows alone: the system's own events — the restarts, what
// broke a boot, the failed runs of scheduled tasks — as the snapshot's
// systemLog, with the answers of the two "Show more" readers (nothing older
// than the snapshot holds, and the count of every such event), and the main
// thread's window of model requests for the token chart.

import type { InfiniteData } from '@tanstack/react-query';
import type { LlmRequestItem, LlmRequestsResponse, SystemLogResponse } from '../../api/contract.ts';
import type { Event } from '../../core/contract.ts';
import { readRoute } from '../../console/lib/router/routes.ts';
import { TOKEN_WINDOW } from '../../console/screens/system/SystemScreen.logic.ts';
import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { HOUR, MAIN, ME, MINUTE, PENDING_RESTART, clock, dayAt, event, limits, systemFacts, workspaceQueries, workspaceSnapshot } from './workspace.ts';
import type { Clock } from './workspace.ts';

const SECOND = 1000;

// A restart as the log holds it: the request of an agent's thread and the
// completion the new process wrote `took` later.
function restart(seq: bigint, completedAt: Date, took: number, reason: string, threadId: string | null, extra: Event['payload'] = {}): Event[] {
  return [
    event(seq, 'system.restart.requested', new Date(completedAt.getTime() - took), { agentName: 'engineer', threadId, targetThreadId: MAIN, payload: { reason } }),
    event(seq + 2n, 'system.restart.completed', completedAt, { actor: 'system', targetThreadId: MAIN, payload: { reason, requestSeq: Number(seq), ...extra } }),
  ];
}

function exception(seq: bigint, at: Date, payload: Event['payload']): Event {
  return event(seq, 'system.exception', at, { actor: 'system', payload });
}

// The system's events, in seq order: fourteen of the restarts' kind — six
// restarts completed, the migration that failed in one of them, the request
// in the way — and two failed runs of scheduled tasks.
function systemLog(at: Clock): Event[] {
  const started = systemFacts(at).process.startedAt;
  const failedBoot = dayAt(at, 5, 19, 40);

  const log = [
    ...restart(418n, dayAt(at, 9, 21, 14), 34 * SECOND, 'Telegram pacing', null),
    ...restart(538n, dayAt(at, 6, 13, 52), 41 * SECOND, 'Key accounts for services', null),
    ...restart(610n, failedBoot, 36 * SECOND, 'App slugs in the registry', null, { migrationsFailed: ['0041_app_slug'] }),
    exception(611n, new Date(failedBoot.getTime() - 4 * SECOND), { scope: 'migrate-deploy', error: '0041_app_slug: column "slug" of relation "apps" already exists — later migrations are blocked' }),
    ...restart(650n, dayAt(at, 4, 11, 6), 33 * SECOND, '0041_app_slug fixed, marked rolled-back', null),
    ...restart(882n, new Date(started.getTime() - 2 * HOUR - 19 * MINUTE), 31 * SECOND, 'DesignSync for designer', null),
    exception(905n, at.ago(12 * HOUR + 38 * MINUTE), { slug: 'db-backup', status: 'failed', exitCode: 127, error: 'pg_dump: command not found' }),
    ...restart(960n, started, 38 * SECOND, 'new version 3f9c21e', null),
    event(BigInt(PENDING_RESTART.seq), 'system.restart.requested', at.ago(PENDING_RESTART.ago), {
      agentName: PENDING_RESTART.requestedBy,
      threadId: PENDING_RESTART.threadId,
      targetThreadId: MAIN,
      payload: { reason: PENDING_RESTART.reason },
    }),
    exception(996n, at.ago(8 * MINUTE), { slug: 'mail-sync', status: 'failed', exitCode: 1, error: 'IMAP: connection timed out after 30s' }),
  ];

  return log.sort((a, b) => (a.seq < b.seq ? -1 : 1));
}

// What GET /api/system/log answers before the oldest event the store holds:
// no older page, and the count of every event of the kind.
function olderLog(before: bigint, total: number): InfiniteData<SystemLogResponse, bigint | null> {
  return { pages: [{ events: [], total }], pageParams: [before] };
}

const MODEL = 'gpt-5.2';

// The main thread's model requests since the morning, oldest first: turns
// of one to six requests whose input grows with the tool results, read from
// the prompt cache except after a long pause; one cache-prewarm ping and one
// failed call among them. The same numbers on every opening.
function modelRequests(at: Clock): LlmRequestItem[] {
  let seed = 20;
  const rand = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return seed / 2_147_483_648;
  };
  const rows: LlmRequestItem[] = [];
  let ago = 10 * HOUR + 40 * MINUTE;
  let context = 36_000;
  let pause = 0;

  const row = (fields: Partial<LlmRequestItem>): void => {
    const id = `req-${rows.length + 1}`;

    rows.push({
      id,
      createdAt: at.ago(ago),
      threadId: MAIN,
      provider: 'openai',
      model: MODEL,
      responseId: `resp-${rows.length + 1}`,
      previousResponseId: rows.length > 0 ? `resp-${rows.length}` : null,
      lastSeq: null,
      iteration: 1,
      purpose: 'turn',
      cacheDiagnostic: null,
      cacheMissReason: null,
      cacheMissedTokens: null,
      status: 'completed',
      error: null,
      serviceTier: 'default',
      durationMs: null,
      inputTokens: null,
      cachedTokens: null,
      cacheWriteTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      ...fields,
    });
  };

  for (let turn = 0; ago > 9 * MINUTE; turn += 1) {
    const requests = 1 + Math.floor(rand() * 6);
    // The cache of a thread left alone for an hour is gone.
    const expired = pause > 55 * MINUTE;

    for (let iteration = 1; iteration <= requests && ago > 7 * MINUTE; iteration += 1) {
      const fresh = Math.round(iteration === 1 ? 500 + rand() * 2_200 : 900 + rand() * 6_400);
      const cold = expired && iteration === 1;
      const output = Math.round(120 + rand() * (iteration === requests ? 1_500 : 520));
      const reasoning = Math.round(output * (0.15 + rand() * 0.4));
      const durationMs = Math.round(1_800 + output * 9 + rand() * 2_600);

      context += fresh;
      row({
        iteration,
        cacheDiagnostic: cold ? 'comparison_response_not_found' : 'cache_hit',
        durationMs,
        inputTokens: context,
        cachedTokens: cold ? 0 : context - fresh,
        cacheWriteTokens: cold ? context : fresh,
        outputTokens: output,
        reasoningTokens: reasoning,
        totalTokens: context + output,
      });
      context += output - reasoning;
      ago -= durationMs + 4 * SECOND + rand() * 50 * SECOND;
    }

    if (turn === 9) {
      row({ purpose: 'keepalive', cacheDiagnostic: 'cache_hit', durationMs: 940, inputTokens: context, cachedTokens: context, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: context });
    }
    if (turn === 13) {
      row({ status: 'request_failed', error: '503 The server is overloaded. Retry the request.', durationMs: 30_000, responseId: null });
    }
    // The history is folded once it nears the window.
    if (context > 118_000) {
      context = 41_000;
    }

    pause = (turn % 5 === 4 ? 58 + rand() * 30 : 3 + rand() * 24) * MINUTE;
    ago -= pause;
  }

  return rows;
}

export function systemDemo(): ConsoleDemo {
  const at = clock();
  const log = systemLog(at);
  const oldest = log[0]!.seq;
  const restarts = log.filter(entry => entry.type !== 'system.exception' || entry.payload.scope === 'migrate-deploy').length;
  const requests: LlmRequestsResponse = { requests: modelRequests(at) };

  return {
    route: readRoute('/system'),
    me: ME,
    snapshot: workspaceSnapshot(at, { systemLog: log }),
    queries: [
      ...workspaceQueries(at),
      { key: ['limits'], data: limits(at) },
      { key: ['llm-requests', MAIN, TOKEN_WINDOW], data: requests },
      { key: ['system-log', 'restart', String(oldest)], data: olderLog(oldest, restarts) },
      { key: ['system-log', 'all', String(oldest)], data: olderLog(oldest, log.length) },
    ],
  };
}
