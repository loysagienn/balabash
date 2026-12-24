// GET /api/system over the stand (src/test-support/stand.ts): the machine
// read from the kernel, the process's own facts, the database by its size
// read, the file area of the session's workspace once walked, the restart
// in the way — another workspace's request a bare fact, its threads a
// count, never their names; and the system log of the snapshot — the
// newest system.* events the stream would show this workspace, in seq
// order, which the console's system domain reproduces from the tail.
//
// Run: npm test

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';
import type { SnapshotResponse, SystemLogResponse, SystemResponse } from './contract.ts';
import { eventAction } from '../console/store/events.ts';
import { snapshot as snapshotFixture } from '../console/store/fixtures.ts';
import { initialSystem, systemReducer } from '../console/store/system/reducer.ts';
import { snapshotLoadDone } from '../console/store/stream/actions.ts';

let stand: Stand;
let prisma: typeof import('../db/client.ts')['prisma'];
let appendEvent: typeof import('../core/append.ts')['appendEvent'];
let measureFileAreaTotals: typeof import('../workspace/totals.ts')['measureFileAreaTotals'];
let readSystemLog: typeof import('./snapshot.ts')['readSystemLog'];
let getEventsAfter: typeof import('../core/events.ts')['getEventsAfter'];
let startRestartModule: typeof import('../runtime/restart.ts')['startRestartModule'];
let ensureMainThread: typeof import('../core/threads.ts')['ensureMainThread'];
let startThread: typeof import('../core/threads.ts')['startThread'];

before(async () => {
  stand = await startStand();
  // The snapshot's agent catalog names the coordinator's model from the
  // config (src/api/snapshot.ts coordinatorView); the stand strips it.
  process.env.MAIN_OPENAI_MODEL = 'gpt-5.2';
  ({ prisma } = await import('../db/client.ts'));
  ({ appendEvent } = await import('../core/append.ts'));
  ({ measureFileAreaTotals } = await import('../workspace/totals.ts'));
  ({ readSystemLog } = await import('./snapshot.ts'));
  ({ getEventsAfter } = await import('../core/events.ts'));
  ({ startRestartModule } = await import('../runtime/restart.ts'));
  ({ ensureMainThread, startThread } = await import('../core/threads.ts'));
});

after(async () => {
  delete process.env.MAIN_OPENAI_MODEL;
  await stand.stop();
});

describe('GET /api/system', () => {
  test('answers the machine, the process, the database and no file area before a walk; signed out it is a 401', async () => {
    const reply = await stand.request('GET', '/api/system');

    assert.equal(reply.status, 200, reply.text);

    const body = reply.json<SystemResponse>();

    assert.ok(body.at instanceof Date);
    assert.ok(body.machine.uptimeSeconds > 0);
    assert.ok(body.machine.cpu.cores >= 1);
    assert.equal(body.machine.cpu.loadAvg.length, 3);
    assert.ok(body.machine.memory === null || body.machine.memory.totalBytes > body.machine.memory.usedBytes);
    assert.ok(body.machine.disk === null || body.machine.disk.totalBytes >= body.machine.disk.usedBytes);
    assert.equal(body.process.pid, process.pid);
    assert.equal(body.process.node, process.version);
    assert.ok(body.process.startedAt instanceof Date);
    assert.ok(body.process.uptimeSeconds > 0);
    assert.ok(body.process.rssBytes > 0);
    assert.deepEqual({ sessions: body.process.liveSessions, jobs: body.process.runningPrograms }, { sessions: 0, jobs: 0 });
    assert.equal(body.database.available, true);
    assert.ok((body.database.sizeBytes ?? 0) > 0);
    assert.equal(body.database.error, null);
    // The stand's database is the embedded one on this host; its storage the local driver.
    assert.equal(body.database.local, true);
    assert.deepEqual(body.fileStorage, { kind: 'local', bytes: 0 });
    assert.equal(body.fileArea, null);
    assert.deepEqual(body.restart, { pending: null });
    // Unbundled, the process has no build stamp; the checkout is read at the
    // telemetry's start, which the stand does not run.
    assert.deepEqual({ commit: body.process.commit, branch: body.process.branch, dirty: body.process.dirty, builtAt: body.process.builtAt, checkout: body.process.checkout }, { commit: null, branch: null, dirty: false, builtAt: null, checkout: null });

    assert.equal((await stand.request('GET', '/api/system', { cookie: null })).status, 401);
  });

  test('answers the file area of the session’s workspace once walked, per top-level folder too', async () => {
    const filesDir = (await import('../workspace/layout.ts')).workspaceFilesDir(stand.workspaceId);

    await fs.mkdir(path.join(filesDir, 'renovation'), { recursive: true });
    await fs.writeFile(path.join(filesDir, 'notes.md'), 'abc');
    await fs.writeFile(path.join(filesDir, 'renovation', 'AGENTS.md'), '1234');
    await measureFileAreaTotals(stand.workspaceId);

    const body = (await stand.request('GET', '/api/system')).json<SystemResponse>();

    assert.ok(body.fileArea);
    assert.ok(body.fileArea.measuredAt instanceof Date);
    assert.deepEqual({ files: body.fileArea.files, bytes: body.fileArea.bytes, folders: body.fileArea.folders, complete: body.fileArea.complete, unreadable: body.fileArea.unreadable }, { files: 2, bytes: 7, folders: { renovation: { files: 1, bytes: 4 } }, complete: true, unreadable: 0 });
  });
});

describe('the system log of the snapshot', () => {
  const headSeq = async () => (await prisma.event.aggregate({ _max: { seq: true } }))._max.seq ?? 0n;

  test('carries this workspace’s and the installation’s system events in seq order, never another workspace’s', async () => {
    const foreign = randomUUID();

    await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'a new build', requestedBy: 'engineer' } });
    await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: null, payload: { scope: 'migrate-deploy', error: 'migration 0041 failed' } });
    await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: foreign, payload: { scope: 'workspace-job', slug: 'elsewhere', error: 'not ours' } });
    await appendEvent({ type: 'system.restart.completed', actor: 'system', workspaceId: stand.workspaceId, threadId: null, targetThreadId: stand.mainThreadId, payload: { reason: 'a new build', requestSeq: 1 } });

    const snapshot = (await stand.request('GET', '/api/snapshot')).json<SnapshotResponse>();
    const log = snapshot.systemLog;

    assert.deepEqual(
      log.map(event => [event.type, event.workspaceId]),
      [
        ['system.restart.requested', stand.workspaceId],
        ['system.exception', null],
        ['system.restart.completed', stand.workspaceId],
      ],
    );
    assert.ok(log.every((event, i) => i === 0 || event.seq > log[i - 1].seq));
    assert.equal(log[0].payload.requestedBy, 'engineer');
  });

  test('the replay of the tail over the snapshot equals the next snapshot', async () => {
    const asOfSeq = await headSeq();
    const hydrated = await readSystemLog(stand.workspaceId);

    await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'another build' } });
    await appendEvent({ type: 'user.message', actor: 'user', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { text: 'not a system event', source: 'web' } });
    await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: randomUUID(), payload: { error: 'another workspace' } });
    await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: null, payload: { scope: 'supervisor-rollback', error: 'rolled back' } });

    // The tail as the stream serves it: this workspace's events after the stamp.
    const tail = (await getEventsAfter(asOfSeq, { limit: 1000 })).filter(event => event.workspaceId === stand.workspaceId || event.workspaceId === null);
    let state = systemReducer(initialSystem, snapshotLoadDone(snapshotFixture({ asOfSeq, systemLog: hydrated })));

    for (const event of tail) {
      state = systemReducer(state, eventAction(event));
    }

    const next = await readSystemLog(stand.workspaceId);

    assert.equal(next.length, hydrated.length + 2);
    assert.deepEqual(
      state.log.map(event => [event.seq, event.type]),
      next.map(event => [event.seq, event.type]),
    );
  });
});

describe('GET /api/system/log', () => {
  test('pages the same log for “Show more”: the newest of a kind before a seq, in seq order, with the count of the kind; never another workspace’s', async () => {
    const total = async (query: string) => (await stand.request('GET', `/api/system/log?limit=1${query}`)).json<SystemLogResponse>().total;
    // The tests before this one left events of their own: the counts are deltas.
    const were = { all: await total(''), restart: await total('&kind=restart'), exception: await total('&kind=exception') };
    const foreign = randomUUID();
    const r1 = await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'a build', requestedBy: 'engineer' } });

    assert.ok(r1.written);

    const x1 = await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: null, payload: { scope: 'migrate-deploy', error: 'one' } });

    await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: foreign, payload: { scope: 'workspace-job', error: 'not ours' } });

    const c1 = await appendEvent({ type: 'system.restart.completed', actor: 'system', workspaceId: stand.workspaceId, threadId: null, targetThreadId: stand.mainThreadId, payload: { reason: 'a build', requestSeq: Number(r1.event.seq) } });
    const x2 = await appendEvent({ type: 'system.exception', actor: 'system', workspaceId: stand.workspaceId, payload: { scope: 'workspace-job', error: 'two' } });

    assert.ok(x1.written);
    assert.ok(c1.written);
    assert.ok(x2.written);

    // Every kind, the newest two: the count is of every event the workspace may see (not the foreign one).
    const all = (await stand.request('GET', '/api/system/log?limit=2')).json<SystemLogResponse>();

    assert.deepEqual(
      all.events.map(e => e.seq),
      [c1.event.seq, x2.event.seq],
    );
    assert.equal(all.total, were.all + 4);

    // Before the completion, restarts only: the request, counted with the completion.
    const restarts = (await stand.request('GET', `/api/system/log?kind=restart&before=${c1.event.seq}&limit=1`)).json<SystemLogResponse>();

    assert.deepEqual(
      restarts.events.map(e => [e.seq, e.type]),
      [[r1.event.seq, 'system.restart.requested']],
    );
    assert.equal(restarts.total, were.restart + 2);

    // Exceptions: the installation's and this workspace's, not the other workspace's.
    const exceptions = (await stand.request('GET', '/api/system/log?kind=exception&limit=2')).json<SystemLogResponse>();

    assert.deepEqual(
      exceptions.events.map(e => e.payload.error),
      ['one', 'two'],
    );
    assert.equal(exceptions.total, were.exception + 2);

    assert.equal((await stand.request('GET', '/api/system/log?kind=other')).status, 400);
    assert.equal((await stand.request('GET', '/api/system/log?before=abc')).status, 400);
    assert.equal((await stand.request('GET', '/api/system/log?limit=0')).status, 400);
    assert.equal((await stand.request('GET', '/api/system/log', { cookie: null })).status, 401);
  });
});

describe('the restart in the way, as this workspace may see it', () => {
  const until = async <T,>(read: () => Promise<T | null>, timeoutMs = 15_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const value = await read();

      if (value !== null) {
        return value;
      }

      assert.ok(Date.now() < deadline, 'the restart module did not pick the request up in time');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };

  test('pending remote work, then a delivery in flight, keep a quiet process from restarting', async () => {
    let remoteWork = true;
    let deliveryWork = true;
    let opened = false;
    const restarts = startRestartModule({
      isBusy: () => false,
      hasProgramWork: () => false,
      hasRemoteWork: () => remoteWork,
      hasDeliveryWork: () => deliveryWork,
      onRestartWindow: async () => { opened = true; },
      pollIntervalMs: 50,
    });

    try {
      const request = await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'remote work' } });
      assert.ok(request.written);
      // Place the stand's events outside the quiet window.
      await prisma.event.updateMany({ data: { createdAt: new Date(Date.now() - 60_000) } });
      const waiting = await until(async () => {
        const { pending } = (await stand.request('GET', '/api/system')).json<SystemResponse>().restart;
        return pending?.seq === Number(request.event.seq) && pending.waiting?.logQuiet ? pending.waiting : null;
      });
      assert.deepEqual(waiting, { threads: [], otherThreads: 0, secretaryTurn: false, programWork: false, remoteWork: true, deliveryWork: true, logQuiet: true });
      assert.equal(opened, false);
      remoteWork = false;
      await until(async () => {
        const { pending } = (await stand.request('GET', '/api/system')).json<SystemResponse>().restart;
        return pending?.waiting && !pending.waiting.remoteWork ? true : null;
      });
      // A few polls on: the delivery alone still holds the window.
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(opened, false);
      deliveryWork = false;
      await until(async () => opened || null);
    } finally {
      restarts.stop();
    }
  });

  test('another workspace’s request is a bare fact — no reason, no requester, no thread — and its threads in the way a count; an own request names its own', async () => {
    const other = await prisma.workspace.create({ data: {} });
    const otherMain = await ensureMainThread(other.id);
    const foreignChild = await startThread({ workspaceId: other.id, parentThreadId: otherMain.id, agent: 'engineer', title: 'foreign confidential title', actor: 'system' });
    // The safe window never opens: a secretary turn is always in flight.
    const restarts = startRestartModule({
      isBusy: () => true,
      hasProgramWork: () => false,
      hasRemoteWork: () => false,
      hasDeliveryWork: () => false,
      onRestartWindow: () => assert.fail('the window must not open'),
      pollIntervalMs: 50,
      // The requester is told what holds its restart at the first poll.
      pendingNotifyAfterMs: 0,
    });
    // What the requester's workspace was told about its pending restart.
    const told = async (mainThreadId: string, reason: string): Promise<string | null> => {
      const rows = await prisma.event.findMany({ where: { threadId: mainThreadId, type: 'thread.notification' }, orderBy: { seq: 'asc' } });
      const texts = rows.map(row => String((row.payload as { text?: unknown }).text));

      return texts.find(text => text.includes(`(${reason})`)) ?? null;
    };

    try {
      // Even a request from the former schema waits for the busy thread.
      const foreign = await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: other.id, threadId: foreignChild.id, payload: { reason: 'foreign confidential reason', requestedBy: 'engineer', force: true } });

      assert.ok(foreign.written);
      const seen = await until(async () => {
        const body = (await stand.request('GET', '/api/system')).json<SystemResponse>();
        const pending = body.restart.pending;

        return pending && pending.seq === Number(foreign.event.seq) && pending.waiting ? pending : null;
      });

      assert.deepEqual(
        { own: seen.own, reason: seen.reason, requestedBy: seen.requestedBy, threadId: seen.threadId, threads: seen.waiting?.threads, otherThreads: seen.waiting?.otherThreads, secretaryTurn: seen.waiting?.secretaryTurn },
        { own: false, reason: null, requestedBy: null, threadId: null, threads: [], otherThreads: 1, secretaryTurn: true },
      );
      assert.ok(!('force' in seen));
      assert.ok(seen.requestedAt instanceof Date);
      assert.ok(!JSON.stringify(seen).includes('foreign confidential'));

      // The workspace's own request, blocked by the other workspace's thread
      // and by a child of its own: its words, its thread named, the other's counted.
      const ownChild = await startThread({ workspaceId: stand.workspaceId, parentThreadId: stand.mainThreadId, agent: 'engineer', title: 'own thread', actor: 'system' });
      const own = await appendEvent({ type: 'system.restart.requested', actor: 'task', task: { slug: 'maintenance', runId: 'run-1' }, workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'my build' } });

      assert.ok(own.written);
      const mine = await until(async () => {
        const body = (await stand.request('GET', '/api/system')).json<SystemResponse>();
        const pending = body.restart.pending;

        return pending && pending.seq === Number(own.event.seq) && pending.waiting && pending.waiting.threads.length ? pending : null;
      });

      assert.deepEqual(
        { own: mine.own, reason: mine.reason, requestedBy: mine.requestedBy, threadId: mine.threadId, threads: mine.waiting?.threads, otherThreads: mine.waiting?.otherThreads },
        { own: true, reason: 'my build', requestedBy: 'task maintenance', threadId: stand.mainThreadId, threads: [{ id: ownChild.id, title: 'own thread', agent: 'engineer' }], otherThreads: 1 },
      );

      // The notification of a long-pending request follows the same rule:
      // each workspace reads its own threads by name and the other's as a count.
      // (Whether the log is quiet yet closes the text, by the moment of the poll.)
      const mineTold = await until(() => told(stand.mainThreadId, 'my build'));
      const foreignTold = await until(() => told(otherMain.id, 'foreign confidential reason'));

      assert.match(mineTold, /^Restart is still pending \(my build\) — waiting for: an agent turn in flight in 1 thread\(s\): own thread and 1 thread\(s\) of other workspaces, a secretary turn in flight[,.]/);
      assert.ok(!mineTold.includes('foreign confidential'));
      assert.match(foreignTold, /^Restart is still pending \(foreign confidential reason\) — waiting for: an agent turn in flight in 1 thread\(s\): foreign confidential title, a secretary turn in flight[,.]/);
      assert.ok(!foreignTold.includes('own thread'));
    } finally {
      restarts.stop();
    }
  });
});
