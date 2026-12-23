// Process entry. Start order (design doc): db → files → tombstone of
// orphaned threads → agent catalog → services and capability tree → web → channel adapters
// (telegram when configured) → router → consumers → restart module. The
// process runs under supervisor.js: a clean exit with RESTART_EXIT_CODE
// relaunches it, exit 0 stops the pair.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Consumer } from './core/consumers.ts';
import { prisma } from './db/client.ts';
import { config } from './config/index.ts';
import { COORDINATOR_AGENT, listActiveTurnThreads } from './core/threads.ts';
import { extensionFilesApi } from './files/index.ts';
import { loadAgents, repositoryAgentNames } from './capabilities/agent-catalog.ts';
import { spawnAgentRun } from './capabilities/agent-runtime.ts';
import { riseTurnAgentRun, spawnTurnAgentRun } from './capabilities/turn-agent-runtime.ts';
import { resumeThreadRuns, tombstoneUnresumableThreads } from './capabilities/resume-runs.ts';
import { journalExtensionFailure } from './runtime/extension-journal.ts';
import { loadRemoteAgents } from './capabilities/remote-agent-source.ts';
import { createRemoteDriverContext, refreshRemoteSecretTargets, registerRemoteSecretTargets } from './capabilities/remote-agent-secrets.ts';
import { startReauthDetector } from './capabilities/reauth-detector.ts';
import { hasRunningWork, startTree, stopRunningWork } from './tree/index.ts';
import { startScheduleHeart } from './schedule/heart.ts';
import { hasUnsettledRuns, sweepAbortedRuns } from './schedule/programs.ts';
import { startWorkspaceIndexer } from './workspace/indexer.ts';
import { startFileAreaTotals } from './workspace/totals.ts';
import { sweepProcessGroups } from './runtime/process-groups.ts';
import { startTelemetry } from './runtime/telemetry.ts';
import { startSessionCleanup } from './capabilities/session-cleanup.ts';
import { createCoordinatorRun, settleMainThreadStates } from './coordinator/index.ts';
import { hasActiveTurns, settleLeftRunning, threadsWithActiveTurns } from './harness/turn-run.ts';
import { startWebServer } from './api/index.ts';
import { startBrowserLink } from './browser-link/index.ts';
import { startThreadRouter } from './runtime/router.ts';
import { isRemoteEngineBusy, openRemoteThread, remoteFacade, startRemoteEngine } from './remote/engine.ts';
import { RESTART_EXIT_CODE, completePendingRestarts, startRestartModule } from './runtime/restart.ts';
import { journalUnhandledRejections } from './runtime/unhandled-rejections.ts';
import { initTelegramBot } from './adapters/telegram/bot.ts';
import { isTelegramDeliveryBusy, startTelegramDelivery } from './adapters/telegram/delivery.ts';
import { startCcrAdapter } from './adapters/ccr/index.ts';
import { startClaudeSessionJournal } from './harness/claude-sdk/session-journal.ts';
import { startPlanLimitsWatch } from './harness/claude-sdk/plan-limits.ts';
import { startCodexPlanLimits } from './harness/codex-sdk/plan-limits.ts';
import { startCodexSessionJournal } from './harness/codex-sdk/session-journal.ts';

// A crashed app can leave programs and workspace commands running. Stop
// their groups even if the database takes time to come back up.
sweepProcessGroups();

// Pending migrations are applied before anything else touches the database:
// schema changes ride the same restart as the code that needs them. A
// failure is survivable BY DESIGN — booting continues on the old schema with
// a loud journal instead of exiting: a broken migration file lives in the
// repo, not in dist/, so a crash-exit would loop forever and no bundle
// rollback could cure it. The additive-only migration discipline lives in
// the repository's DEVELOPMENT.md; the error reaches the user through
// completePendingRestarts and system.exception.
let migrationsError: string | null = null;

try {
  const { stdout } = await promisify(execFile)(
    path.resolve('node_modules', '.bin', 'prisma'),
    ['migrate', 'deploy'],
    { timeout: 120_000 },
  );

  console.log(`[app] migrations: ${stdout.trim().split('\n').at(-1) ?? 'done'}`);
} catch (error) {
  const execError = error as { stderr?: string; message?: string };

  migrationsError = (execError.stderr?.trim() || execError.message || String(error)).slice(0, 2000);
  console.error('[app] prisma migrate deploy failed (booting anyway):', migrationsError);
}

await prisma.$queryRaw`SELECT 1`;
console.log('[app] balabash: database reachable');

if (!process.env.OPERATOR_WORKSPACE_ID && process.env.OPERATOR_USER_ID) {
  console.warn('[app] OPERATOR_USER_ID is the former name of OPERATOR_WORKSPACE_ID — rename it in .env');
}

// Runs live only in memory, sessions in their SDK's store: a thread the
// previous process left active gets its run back below when its session is
// named in the journal (resume-runs.ts); one without a session is cancelled
// here, before anything can address it. Remote threads (the mirrors of
// sessions in external systems, src/remote) are not orphans: they have no
// run, and the remote engine picks them up from their rows.
const tombstoned = await tombstoneUnresumableThreads();

if (tombstoned > 0) {
  console.log(`[app] tombstoned ${tombstoned} orphaned threads without a saved session`);
}

// Settle the previous process's running programs as aborted
// before the web, resumed threads or schedule can start new runs.
await sweepAbortedRuns();

// The catalog: the repository's agents, then the installation's remote agent
// kinds (data/remote-agents) — a kind that fails to load is skipped loudly,
// not fatal (remote-agent-source.ts).
loadAgents(
  await loadRemoteAgents({
    context: kind => createRemoteDriverContext(kind, extensionFilesApi),
    repositoryAgents: repositoryAgentNames(),
    report: journalExtensionFailure,
  }),
);
registerRemoteSecretTargets();
await refreshRemoteSecretTargets();

// The tree of the capability catalog: its services join the connections
// layer before the web surface and the schedule can ask for one.
await startTree(journalExtensionFailure);

const webServer = startWebServer();

// Channel adapters are optional: Telegram
// exists only when TELEGRAM_BOT_TOKEN is set. The core does not know which
// channels are up — every channel is a log consumer plus a user.message
// source, nothing else.
const telegram = config.telegramEnabled ? await initTelegramBot() : null;

if (!telegram) {
  console.log('[app] telegram: disabled (no TELEGRAM_BOT_TOKEN)');
}

const consumers: Consumer[] = [];

// The links the extensions of users' browsers open to the console domain
// (src/browser-link): WebSocket upgrades of the web server. Not a log
// consumer, but it stops like one.
consumers.push({ name: 'browser-link', stop: startBrowserLink(webServer) });

// The session journals: the course of every SDK session (session.* events)
// observed from the stream taps of both harnesses — before the router, so
// no session starts unobserved. Not log consumers, but they stop like them.
consumers.push({ name: 'claude-session-journal', stop: startClaudeSessionJournal() });
consumers.push({ name: 'codex-session-journal', stop: startCodexSessionJournal() });
// The Claude plan's rate limits, measured through the live Claude sessions
// the tap shows (the console's "Plan limits" card).
consumers.push({ name: 'claude-plan-limits', stop: startPlanLimitsWatch() });
// The Codex account's rate limits, measured through the CLI's app-server on
// demand (the same card).
consumers.push({ name: 'codex-plan-limits', stop: startCodexPlanLimits() });

// A main thread the previous process left in `run` (it died mid-turn) is
// settled to `wait` before the router can rise a coordinator over it — after
// a crash the next routed event may be hours away, and only a routed event
// rises the run that would otherwise answer for the stale state.
await settleMainThreadStates();

// The same for the child threads run on turns (an orchestrator): no session
// of theirs is resumed below — their runs rise on the first event addressed
// to them, and every boot addresses them one (completePendingRestarts).
try {
  await settleLeftRunning(await listActiveTurnThreads());
} catch (error) {
  console.error('[app] settling the threads run on turns failed:', error);
}

// The threads that survived the sweep resume their sessions — runs
// registered before the router starts, so what was addressed to them while
// the process was down reaches them in order.
const resumedRuns = await resumeThreadRuns();

if (resumedRuns.resumed + resumedRuns.failed > 0) {
  console.log(`[app] resumed ${resumedRuns.resumed} thread runs (${resumedRuns.failed} could not resume)`);
}

consumers.push(
  startThreadRouter({
    // Lazy rise: a remote thread's facade (no run — the engine answers for
    // it, after a restart as before), the run of a thread run on turns (its
    // context is the log — nothing to resume), and the coordinator of a main
    // thread. Any other active child has its run registered — spawned, or
    // resumed at boot (resume-runs.ts).
    createRun: thread => {
      if (thread.remote) {
        return remoteFacade(thread);
      }

      if (thread.turns) {
        return riseTurnAgentRun(thread);
      }

      if (thread.parentId !== null || thread.agent !== COORDINATOR_AGENT) {
        return null;
      }

      const run = createCoordinatorRun({ threadId: thread.id, workspaceId: thread.workspaceId });

      return {
        accept: run.accept,
        // The main thread is eternal; a coordinator run has nothing to abort.
        abort: () => {},
        // No surface addresses a soft stop to the main thread (thread.interrupt
        // is a one-hop-down command); the coordinator's turn runs to its end.
        interrupt: () => {},
      };
    },

    // A remote thread opens (or adopts) its session through the engine; a
    // thread run on turns gets its run of turns; any other child is a
    // session agent's run.
    spawnRun: (thread, startedEvent) => {
      if (thread.remote) {
        return openRemoteThread(thread, startedEvent);
      }

      return thread.turns ? spawnTurnAgentRun(thread, startedEvent) : spawnAgentRun(thread, startedEvent);
    },
  }),
);

if (telegram) {
  consumers.push(startTelegramDelivery({ bot: telegram.bot }));
}

// Claude remote-control: after the router — its inbound user.message events
// need the runs to be reachable.
const ccr = config.ccrEnabled ? await startCcrAdapter() : null;

if (ccr) {
  consumers.push(ccr.consumer);
} else {
  console.log('[app] ccr: disabled (CCR_ENABLED is not "true")');
}

consumers.push(startReauthDetector());

// The schedule heart fires due triggers. Not a log consumer, but it stops like one.
consumers.push(startScheduleHeart());

// The remote engine's heart: the remote threads' sessions read on their
// rhythm, the mirror kept, the pause and the wake-up. Not a log consumer,
// but it stops like one.
consumers.push(startRemoteEngine());

// The workspace annotation indexer: background hygiene giving workspace
// files titles/descriptions when their writers left none. Not a log
// consumer, but it stops like one. Off under INDEXER_ENABLED="false".
if (config.indexerEnabled) {
  consumers.push(startWorkspaceIndexer());
} else {
  console.log('[app] indexer: disabled (INDEXER_ENABLED=false)');
}

// The totals of every file area (the console's summaries) and the
// machine's telemetry (the System screen): measurements on their own
// timers, not log consumers, but they stop like one.
consumers.push(startFileAreaTotals());
consumers.push(startTelemetry());

// The retention of SDK sessions: once a day the sessions of threads finished
// over SESSION_RETENTION_DAYS ago are deleted from their SDKs' stores. Not a
// log consumer, but it stops like one.
consumers.push(startSessionCleanup());

// Every boot satisfies the restart requests recorded before it — report the
// completions (with the supervisor's rollback marker and a migration
// failure riding along, if any), then watch for new requests.
await completePendingRestarts({ migrationsError });

consumers.push(
  startRestartModule({
    isBusy: hasActiveTurns,
    turnThreads: threadsWithActiveTurns,
    // What runs outside any agent turn does not survive a restart — the runs
    // of programs with the calls and commands they started, a scheduled run
    // from the moment its task is taken until its outcome is journaled and
    // told. The safe window waits for them.
    // On shutdown we stop any work that is still running.
    hasProgramWork: () => hasRunningWork() || hasUnsettledRuns(),
    // The remote engine's verbs in flight (its state is durable; a verb
    // half-way through is better finished than replayed).
    hasRemoteWork: isRemoteEngineBusy,
    // An event the Telegram delivery is half-way through: cut there, it is
    // sent again whole after the restart.
    hasDeliveryWork: isTelegramDeliveryBusy,
    onRestartWindow: () => shutdown(RESTART_EXIT_CODE),
  }),
);

// From here on a rejection nobody handled is journaled and the process goes
// on. Until here it ends the process, as Node has it: a bundle that cannot
// boot must crash, so that the supervisor rolls back to the last good one.
journalUnhandledRejections();

console.log('[app] balabash is running');

// ---------------------------------------------------------------------------
// Shutdown: stop taking input (telegram polling, when running, confirms its
// offset), stop the consumer loops, release the db and exit. The supervisor
// reads the exit code: RESTART_EXIT_CODE relaunches, 0 stops the pair.

let shuttingDown = false;

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.log(`[app] shutting down (exit code ${code})`);

  // CCR first: its sessions re-attach after the restart from the persisted
  // cursors; a clean stop saves them.
  await ccr?.stop().catch(error => {
    console.error('[app] ccr stop failed:', error);
  });

  if (telegram) {
    await telegram.stop().catch(error => {
      console.error('[app] telegram stop failed:', error);
    });
  }

  for (const consumer of consumers) {
    try {
      consumer.stop();
    } catch (error) {
      console.error(`[app] failed to stop consumer "${consumer.name}":`, error);
    }
  }

  // Stop programs and commands. The next boot settles unfinished run records.
  stopRunningWork();

  await prisma.$disconnect().catch(() => {});

  process.exit(code);
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));
