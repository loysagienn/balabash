// The pieces of the snapshot over the stand (src/test-support/stand.ts):
// the last message of the main thread the pinned row shows before the
// thread is opened — the newest user.message or agent.message of the
// thread's feed, authored in it or addressed to it — the threads of
// the api carrying their headless policy (GET /threads/:id answers the
// thread alone; a headless thread refuses the operator's message), and the
// agent catalog the console shows: the coordinator ahead of the catalog,
// the platform's default effort, the model of each agent's newest session
// — and the open requests for installation credentials with the events
// that open and close them, as the bell of the console reads them.
// GET /api/snapshot itself is read once: it answers over the stand, whose
// host is the process's public domain (CONSOLE_DOMAIN), so the app URLs of
// the snapshot are built from it.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accessProfiles, coordinator as secretary } from '../../agents/access.ts';
import { STAND_HOST, startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';
import type { JsonObject, Thread } from '../core/contract.ts';
import type { OpenSecretRequestView, SecretRequestResponse, ThreadResponse, ThreadsResponse } from './contract.ts';
import { foldSession } from '../projections/session.ts';
import type { SessionView } from '../projections/session.ts';
import { eventAction } from '../console/store/events.ts';
import { snapshot as snapshotFixture } from '../console/store/fixtures.ts';
import { initialSecretRequests, secretRequestsReducer } from '../console/store/secret-requests/reducer.ts';
import { snapshotLoadDone } from '../console/store/stream/actions.ts';

type ErrorBody = { error: { code: string; message: string } };

let stand: Stand;
let appendEvent: typeof import('../core/append.ts')['appendEvent'];
let readMainLastMessage: typeof import('./snapshot.ts')['readMainLastMessage'];
let readAgents: typeof import('./snapshot.ts')['readAgents'];
let loadAgents: typeof import('../capabilities/agent-catalog.ts')['loadAgents'];
let getAgents: typeof import('../capabilities/agent-catalog.ts')['getAgents'];
let isRemoteAgent: typeof import('../capabilities/agent-catalog.ts')['isRemoteAgent'];
let getEventsAfter: typeof import('../core/events.ts')['getEventsAfter'];
let prisma: typeof import('../db/client.ts')['prisma'];
let startedModel: typeof import('../projections/last-model.ts')['startedModel'];
let openSecretRequest: typeof import('../capabilities/secret-requests.ts')['openSecretRequest'];
let readOpenSecretRequests: typeof import('../capabilities/secret-requests.ts')['readOpenSecretRequests'];

before(async () => {
  stand = await startStand();
  ({ appendEvent } = await import('../core/append.ts'));
  ({ readMainLastMessage, readAgents } = await import('./snapshot.ts'));
  ({ loadAgents, getAgents, isRemoteAgent } = await import('../capabilities/agent-catalog.ts'));
  ({ getEventsAfter } = await import('../core/events.ts'));
  ({ prisma } = await import('../db/client.ts'));
  ({ startedModel } = await import('../projections/last-model.ts'));
  ({ openSecretRequest, readOpenSecretRequests } = await import('../capabilities/secret-requests.ts'));
});

after(() => stand.stop());

async function startChild(agent: string, policy: JsonObject = {}): Promise<string> {
  const id = randomUUID();

  await appendEvent({ type: 'thread.started', actor: 'system', workspaceId: stand.workspaceId, threadId: id, targetThreadId: stand.mainThreadId, payload: { agent, title: `${agent} at work`, ...policy } });

  return id;
}

async function written(input: Parameters<typeof appendEvent>[0]): Promise<bigint> {
  const result = await appendEvent(input);

  assert.ok(result.written, `${input.type} not written`);

  return result.event.seq;
}

describe('the last message of the main thread', () => {
  test('is null while the thread has none, then the newest message of its feed, of either side', async () => {
    const main = stand.mainThreadId;

    assert.equal(await readMainLastMessage(null), null);
    assert.equal(await readMainLastMessage(main), null);

    const asked = await written({ type: 'user.message', actor: 'user', workspaceId: stand.workspaceId, threadId: main, payload: { text: 'Start the designer', source: 'web' } });

    assert.equal((await readMainLastMessage(main))?.seq, asked);

    // A tool call after the message is not a message.
    await written({ type: 'tool.call.started', actor: 'agent', agentName: 'coordinator', workspaceId: stand.workspaceId, threadId: main, payload: { callId: 'c1', functionName: 'spawn_agent', input: {} } });
    assert.equal((await readMainLastMessage(main))?.seq, asked);

    const answered = await written({ type: 'agent.message', actor: 'agent', agentName: 'coordinator', workspaceId: stand.workspaceId, threadId: main, payload: { content: [{ type: 'text', text: 'Started.' }] } });
    const message = await readMainLastMessage(main);

    assert.equal(message?.seq, answered);
    assert.equal(message?.type, 'agent.message');
    assert.deepEqual(message?.payload, { content: [{ type: 'text', text: 'Started.' }] });

    // A child's report addressed to the main thread is in its feed too —
    // the same selection as GET /threads/:id/events.
    const child = await startChild('engineer');
    const reported = await written({ type: 'agent.message', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: child, targetThreadId: main, payload: { content: [{ type: 'text', text: 'Done.' }] } });

    assert.equal((await readMainLastMessage(main))?.seq, reported);

    // A message inside the child alone is not the main thread's.
    await written({ type: 'agent.message', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: child, payload: { content: [{ type: 'text', text: 'To myself.' }] } });
    assert.equal((await readMainLastMessage(main))?.seq, reported);
  });
});

describe('the threads of the api and their headless policy', () => {
  test('GET /threads/:id answers the thread with its policy; the list rows carry it too', async () => {
    const headless = await startChild('gardener', { headless: true });
    const surfaced = await startChild('engineer');

    const one = await stand.request('GET', `/api/threads/${headless}`);

    assert.equal(one.status, 200, one.text);

    const body = one.json<ThreadResponse & { headless?: boolean }>();

    assert.equal(body.thread.id, headless);
    assert.equal(body.thread.headless, true);
    assert.equal('headless' in body, false);
    assert.equal((await stand.request('GET', `/api/threads/${surfaced}`)).json<ThreadResponse>().thread.headless, false);

    const list = await stand.request('GET', '/api/threads?status=active&limit=50');

    assert.equal(list.status, 200, list.text);

    const rows = new Map(list.json<ThreadsResponse>().threads.map((t: Thread) => [t.id, t.headless]));

    assert.equal(rows.get(headless), true);
    assert.equal(rows.get(surfaced), false);
    assert.equal(rows.get(stand.mainThreadId), false);
  });

  test('a headless thread takes no message from the operator; a surfaced one does', async () => {
    const headless = await startChild('gardener', { headless: true });
    const surfaced = await startChild('engineer');

    const refused = await stand.request('POST', `/api/threads/${headless}/messages`, { body: { text: 'hello' } });

    assert.equal(refused.status, 409);
    assert.equal(refused.json<ErrorBody>().error.code, 'thread_headless');

    const taken = await stand.request('POST', `/api/threads/${surfaced}/messages`, { body: { text: 'hello' } });

    assert.equal(taken.status, 200, taken.text);
  });
});

describe('the agent catalog of the snapshot', () => {
  // The coordinator's model is the config's; the stand strips the OpenAI
  // variables, so the one the view reads is set here.
  const MODEL = 'gpt-test-model';

  before(() => {
    process.env.MAIN_OPENAI_MODEL = MODEL;
    loadAgents();
  });

  after(() => {
    delete process.env.MAIN_OPENAI_MODEL;
  });

  async function startedOn(threadId: string, agentName: string, model: string | null, workspaceId: string = stand.workspaceId): Promise<void> {
    await written({ type: 'session.started', actor: 'agent', agentName, workspaceId, threadId, payload: { ...(model === null ? {} : { model }), tools: [], mcpServers: [] } });
  }

  test('heads the catalog with the coordinator: the OpenAI engine, the model of the config, its passport and every catalog agent', async () => {
    const [coordinator, ...catalog] = await readAgents(stand.workspaceId);
    const names = getAgents().map(agent => agent.name);

    assert.ok(names.length > 0);
    assert.equal(coordinator.name, 'coordinator');
    assert.equal(coordinator.sdk, 'openai');
    assert.equal(coordinator.model, MODEL);
    assert.deepEqual(coordinator.nodes, secretary.access.nodes);
    assert.deepEqual(coordinator.agents, names);
    assert.deepEqual(coordinator.modes, ['user']);
    assert.equal(coordinator.defaultMode, 'user');
    assert.equal(coordinator.effort, null);
    assert.equal(coordinator.defaultEffort, null);
    assert.equal(coordinator.lastModel, null);
    assert.ok(coordinator.description.length > 0);
    assert.deepEqual(catalog.map(agent => agent.name), names);
  });

  test('gives every catalog agent the platform default effort beside the declared one, and the sdk of its declaration', async () => {
    const [, ...catalog] = await readAgents(stand.workspaceId);
    const declared = new Map(getAgents().map(agent => [agent.name, agent]));

    for (const agent of catalog) {
      const decl = declared.get(agent.name)!;

      if (isRemoteAgent(decl) || decl.sdk === 'llm') {
        continue;
      }

      assert.equal(agent.defaultEffort, 'high', agent.name);
      assert.equal(agent.effort, decl.session.effort ?? null, agent.name);
      assert.equal(agent.model, decl.session.model ?? null, agent.name);
      assert.equal(agent.sdk, decl.sdk, agent.name);
      const profile = decl.access.profile ? accessProfiles[decl.access.profile] : undefined;
      assert.deepEqual(agent.nodes, [...new Set([...(profile?.nodes ?? []), ...(decl.access.nodes ?? [])])]);
    }
  });

  test('reads the model of each agent’s newest session.started in this workspace', async () => {
    const engineer = await startChild('engineer');
    const browser = await startChild('browser');
    const byName = async () => new Map((await readAgents(stand.workspaceId)).map(agent => [agent.name, agent.lastModel]));

    assert.equal((await byName()).get('engineer'), null);

    await startedOn(engineer, 'engineer', 'claude-opus-5-5');
    await startedOn(browser, 'browser', 'claude-sonnet-5');
    assert.equal((await byName()).get('engineer'), 'claude-opus-5-5');
    assert.equal((await byName()).get('browser'), 'claude-sonnet-5');
    assert.equal((await byName()).get('gardener'), null);

    // The newest start wins; a start naming no model leaves the agent without one.
    const second = await startChild('engineer');

    await startedOn(second, 'engineer', 'claude-fable-5-1');
    assert.equal((await byName()).get('engineer'), 'claude-fable-5-1');

    const third = await startChild('browser');

    await startedOn(third, 'browser', null);
    assert.equal((await byName()).get('browser'), null);

    // Another workspace's session is not this one's.
    const foreign = randomUUID();

    await appendEvent({ type: 'thread.started', actor: 'system', workspaceId: foreign, threadId: foreign, payload: { agent: 'gardener', title: 'elsewhere' } });
    await startedOn(foreign, 'gardener', 'claude-opus-5-5', foreign);
    assert.equal((await byName()).get('gardener'), null);
  });

  test('GET /api/snapshot answers over the stand, its app URLs built from the stand\'s own domain', async () => {
    const response = await stand.request('GET', '/api/snapshot');

    assert.equal(response.status, 200, response.text);

    const body = response.json<{ apps: { publicAppsBase: string }; me: { workspaceId: string } }>();

    assert.equal(body.apps.publicAppsBase, `https://${STAND_HOST}/a`);
    assert.equal(body.me.workspaceId, stand.workspaceId);
  });

  // The console's agents reducer folds the tail by the same rule
  // (startedModel over every session.started of a catalog agent); the
  // reducer itself is the console's (store.test.ts), the rule and the
  // tail are replayed here over the server's own reading.
  test('the replay of the tail over the snapshot equals the next snapshot', async () => {
    const lastModels = async () => Object.fromEntries((await readAgents(stand.workspaceId)).map(agent => [agent.name, agent.lastModel]));
    // The stamp as buildSnapshot takes it (readHeadSeq): the head of the log before the projections.
    const asOfSeq = (await prisma.event.aggregate({ _max: { seq: true } }))._max.seq ?? 0n;
    const snapshot = await lastModels();
    const engineer = await startChild('engineer');
    const browser = await startChild('browser');
    const foreign = randomUUID();

    // A model, another agent's model, a start naming no model after a model,
    // an empty model, a start of an agent outside the catalog, a start of
    // another workspace — the tail of one window.
    await startedOn(engineer, 'engineer', 'claude-opus-5-5');
    await startedOn(browser, 'browser', 'claude-sonnet-5');
    await startedOn(engineer, 'engineer', null);
    await startedOn(browser, 'browser', '');
    await written({ type: 'session.started', actor: 'agent', agentName: 'nobody', workspaceId: stand.workspaceId, threadId: engineer, payload: { model: 'claude-opus-5-5', tools: [], mcpServers: [] } });
    await appendEvent({ type: 'thread.started', actor: 'system', workspaceId: foreign, threadId: foreign, payload: { agent: 'gardener', title: 'elsewhere' } });
    await startedOn(foreign, 'gardener', 'claude-opus-5-5', foreign);
    await startedOn(engineer, 'engineer', 'claude-fable-5-1');

    // The tail as the stream serves it: after the snapshot's stamp, this
    // workspace's events (src/api/event-stream.ts visible).
    const tail = (await getEventsAfter(asOfSeq, { limit: 1000 })).filter(event => event.workspaceId === stand.workspaceId || event.workspaceId === null);
    const replay = { ...snapshot };

    for (const event of tail) {
      if (event.type === 'session.started' && event.agentName && Object.hasOwn(replay, event.agentName)) {
        replay[event.agentName] = startedModel(event.payload);
      }
    }

    assert.ok(tail.length >= 8);
    assert.equal(replay.engineer, 'claude-fable-5-1');
    assert.equal(replay.browser, null);
    assert.equal(replay.gardener, null);
    assert.deepEqual(await lastModels(), replay);
  });
});

describe('the sessions of the snapshot', () => {
  // The rail of a long thread reads the model of its session from here: the
  // session.started that named it may lie far outside the loaded feed.
  // The snapshot's agent catalog reads the coordinator's model from the config (stripped on the stand).
  before(() => {
    process.env.MAIN_OPENAI_MODEL = 'gpt-test-model';
  });

  after(() => {
    delete process.env.MAIN_OPENAI_MODEL;
  });

  test('carry the newest state, context and model with effort of each active thread, as the tail folds them', async () => {
    const engineer = await startChild('engineer');
    const asOfSeq = (await prisma.event.aggregate({ _max: { seq: true } }))._max.seq ?? 0n;

    await written({ type: 'session.started', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { model: 'claude-fable-5-1', effort: 'low', tools: [], mcpServers: [] } });
    await written({ type: 'session.state', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { state: 'run' } });
    await written({ type: 'session.context', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { totalTokens: 10, maxTokens: 100, percentage: 10 } });
    // The previous session's fallback is older than the newest start and does not survive it.
    await written({ type: 'session.fallback', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { from: 'claude-fable-5-1', to: 'claude-opus-5', scope: 'session', source: 'refusal', category: 'bio' } });
    await written({ type: 'session.started', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { model: 'claude-opus-5-5', effort: 'high', tools: [], mcpServers: [] } });
    await written({ type: 'session.state', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { state: 'wait' } });

    const response = await stand.request('GET', '/api/snapshot');

    assert.equal(response.status, 200, response.text);

    const sessions = response.json<{ sessions: Record<string, SessionView> }>().sessions;
    const expected = { state: 'wait', context: { used: 10, max: 100 }, started: { model: 'claude-opus-5-5', effort: 'high' } };

    assert.deepEqual(sessions[engineer], expected);

    // The tail folded in its own order lands on the same view.
    let folded: SessionView | null = null;

    for (const event of await getEventsAfter(asOfSeq, { limit: 1000 })) {
      if (event.threadId === engineer) {
        folded = foldSession(folded, event.type, event.payload);
      }
    }

    assert.deepEqual(folded, expected);
  });

  test('a session that fell back after its start runs on the fallback model — the fallback row folds after the start, whatever the type order', async () => {
    const engineer = await startChild('engineer');

    await written({ type: 'session.started', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { model: 'claude-fable-5-1', effort: 'high', tools: [], mcpServers: [] } });
    await written({ type: 'session.fallback', actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId: engineer, payload: { from: 'claude-fable-5-1', to: 'claude-opus-4-8', scope: 'session', source: 'refusal', category: 'cyber' } });

    const response = await stand.request('GET', '/api/snapshot');

    assert.equal(response.status, 200, response.text);
    assert.deepEqual(response.json<{ sessions: Record<string, SessionView> }>().sessions[engineer], {
      state: 'wait',
      context: null,
      started: { model: 'claude-opus-4-8', effort: 'high', fallback: { from: 'claude-fable-5-1', category: 'cyber' } },
    });
  });
});

describe('the open requests for credentials of the snapshot', () => {
  // The bell that stayed open equals the bell after a reload: the console's
  // own reducer (store/secret-requests) hydrated with the rows as the
  // snapshot carried them at the stamp, then fed the tail of the window as
  // the stream serves it — this workspace's events after the stamp — must
  // hold the rows the tables hold now. Compared by id: the order of the
  // store is the snapshot's then the tail's, the bell sorts by moment.
  async function replayed(asOfSeq: bigint, hydrated: OpenSecretRequestView[]): Promise<Record<string, OpenSecretRequestView>> {
    const tail = (await getEventsAfter(asOfSeq, { limit: 1000 })).filter(event => event.workspaceId === stand.workspaceId || event.workspaceId === null);
    let state = secretRequestsReducer(initialSecretRequests, snapshotLoadDone(snapshotFixture({ asOfSeq, secretRequests: hydrated })));

    for (const event of tail) {
      state = secretRequestsReducer(state, eventAction(event));
    }

    return state.byId;
  }

  const byId = (rows: OpenSecretRequestView[]) => Object.fromEntries(rows.map(row => [row.id, row]));
  const headSeq = async () => (await prisma.event.aggregate({ _max: { seq: true } }))._max.seq ?? 0n;

  // A journal that refuses: a trigger of the test's own database raising on
  // the insert of an event whose type ends with the suffix — the fault
  // lands inside the writer's transaction, where a lost connection or a
  // full disk would. Dropped after the body, whatever it did.
  async function withJournalRefusing<T>(suffix: string, body: () => Promise<T>): Promise<T> {
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION refuse_journal() RETURNS trigger AS $$
      BEGIN
        IF NEW.type LIKE '%.' || TG_ARGV[0] THEN RAISE EXCEPTION 'journal refused: %', NEW.type; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER refuse_journal BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION refuse_journal('${suffix}')`);

    try {
      return await body();
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER refuse_journal ON events');
    }
  }

  test('opens a request with its event in one transaction, authored by the issuing thread; issued again, it is the same row at the new moment', async () => {
    const asOfSeq = await headSeq();
    const auth = await startChild('auth');

    assert.deepEqual(await readOpenSecretRequests(stand.workspaceId), []);

    const keys = await openSecretRequest('external-secrets', { workspaceId: stand.workspaceId, threadId: auth, server: 'yandex-direct', fields: [{ key: 'API_KEY', description: 'd1' }, { key: 'LOGIN', description: 'd2' }] });
    const client = await openSecretRequest('oauth-client', { workspaceId: stand.workspaceId, threadId: auth, server: 'google' });
    const rows = await readOpenSecretRequests(stand.workspaceId);

    assert.deepEqual(
      rows.map(row => [row.id, row.kind, row.server, row.fields, row.threadId, row.agent]),
      [
        [keys.id, 'external-secrets', 'yandex-direct', ['API_KEY', 'LOGIN'], auth, 'auth'],
        [client.id, 'oauth-client', 'google', ['client_id', 'client_secret'], auth, 'auth'],
      ],
    );

    const events = (await getEventsAfter(asOfSeq, { limit: 100 })).filter(event => event.type.endsWith('.requested'));

    assert.deepEqual(
      events.map(event => [event.type, event.actor, event.agentName, event.threadId, event.targetThreadId, event.payload]),
      [
        ['secrets.requested', 'agent', 'auth', auth, null, { requestId: keys.id, server: 'yandex-direct', fields: ['API_KEY', 'LOGIN'], requestedAt: rows[0].requestedAt.toISOString() }],
        ['oauth_client.requested', 'agent', 'auth', auth, null, { requestId: client.id, server: 'google', fields: ['client_id', 'client_secret'], requestedAt: rows[1].requestedAt.toISOString() }],
      ],
    );

    // The tail over an empty snapshot opens both.
    assert.deepEqual(await replayed(asOfSeq, []), byId(rows));

    // Issued again from another thread: the same row (the link holds), the
    // new fields, the new thread and moment; the form still answers by the id.
    const stamped = await headSeq();
    const other = await startChild('auth');
    const again = await openSecretRequest('external-secrets', { workspaceId: stand.workspaceId, threadId: other, server: 'yandex-direct', fields: [{ key: 'API_KEY', description: 'd1' }] });
    const after = await readOpenSecretRequests(stand.workspaceId);
    const replaced = after.find(row => row.id === keys.id);

    assert.equal(again.id, keys.id);
    assert.ok(replaced);
    assert.deepEqual([replaced.fields, replaced.threadId], [['API_KEY'], other]);
    assert.ok(replaced.requestedAt.getTime() > rows[0].requestedAt.getTime());
    assert.deepEqual(after.map(row => row.id), [client.id, keys.id], 'the older moment first');

    const form = await stand.request('GET', `/api/secret-requests/${keys.id}`);

    assert.equal(form.status, 200, form.text);
    assert.deepEqual(form.json<SecretRequestResponse>().request.fields.map(field => field.key), ['API_KEY']);

    // The tail over the snapshot that held the first request replaces it in place.
    assert.deepEqual(await replayed(stamped, rows), byId(after));
    assert.deepEqual(await replayed(asOfSeq, []), byId(after));
  });

  test('a refused journal refuses the opening: no row without its event', async () => {
    const auth = await startChild('auth');
    const before = await readOpenSecretRequests(stand.workspaceId);
    const asOfSeq = await headSeq();

    await withJournalRefusing('requested', async () => {
      await assert.rejects(openSecretRequest('external-secrets', { workspaceId: stand.workspaceId, threadId: auth, server: 'notion-mcp', fields: [{ key: 'TOKEN', description: 'd' }] }), /journal refused/);
      await assert.rejects(openSecretRequest('oauth-client', { workspaceId: stand.workspaceId, threadId: auth, server: 'yandex' }), /journal refused/);
    });

    assert.deepEqual(await readOpenSecretRequests(stand.workspaceId), before);
    assert.deepEqual(await getEventsAfter(asOfSeq, { limit: 100 }), []);
  });

  test('another workspace asking for the same server is its own row: unseen, unreachable and untouched here', async () => {
    const foreign = randomUUID();
    const foreignAuth = randomUUID();

    await appendEvent({ type: 'thread.started', actor: 'system', workspaceId: foreign, threadId: foreignAuth, payload: { agent: 'auth', title: 'elsewhere' } });

    const asOfSeq = await headSeq();
    const mine = await readOpenSecretRequests(stand.workspaceId);
    const theirs = await openSecretRequest('external-secrets', { workspaceId: foreign, threadId: foreignAuth, server: 'yandex-direct', fields: [{ key: 'API_KEY', description: 'd1' }] });

    assert.notEqual(theirs.id, mine.find(row => row.server === 'yandex-direct')?.id);
    assert.deepEqual(await readOpenSecretRequests(stand.workspaceId), mine);
    assert.deepEqual(await replayed(asOfSeq, mine), byId(mine), 'the tail of this workspace does not carry the other request');
    assert.deepEqual((await readOpenSecretRequests(foreign)).map(row => [row.id, row.agent]), [[theirs.id, 'auth']]);

    const read = await stand.request('GET', `/api/secret-requests/${theirs.id}`);

    assert.equal(read.status, 404, read.text);

    const posted = await stand.request('POST', `/api/secret-requests/${theirs.id}`, { body: { values: { API_KEY: 'not-mine' } } });

    assert.equal(posted.status, 404, posted.text);
    assert.ok(await prisma.externalServerSecretRequest.findUnique({ where: { id: theirs.id } }), 'the other row stays');
    assert.equal(await prisma.externalServerSecret.count({ where: { server: 'yandex-direct' } }), 0);
  });

  test('closes the request when the values land, in one transaction with its event: a refused journal keeps the row and the values out; then the row is gone and the event names it', async () => {
    const before = await readOpenSecretRequests(stand.workspaceId);
    const keys = before.find(row => row.kind === 'external-secrets');
    const client = before.find(row => row.kind === 'oauth-client');

    assert.ok(keys && client);

    const asOfSeq = await headSeq();
    const values = { API_KEY: 'key-value-7f3a' };
    const clientValues = { client_id: 'client-id-91c0', client_secret: 'client-secret-2e5d' };

    // The journal refuses inside the writer's transaction: the POST fails,
    // the request stays open, no value lands, no event is written.
    await withJournalRefusing('provisioned', async () => {
      const refused = await stand.request('POST', `/api/secret-requests/${keys.id}`, { body: { values } });

      assert.equal(refused.status, 400, refused.text);
      assert.match(refused.json<ErrorBody>().error.message, /journal refused/);

      const refusedClient = await stand.request('POST', `/api/secret-requests/${client.id}`, { body: { values: clientValues } });

      assert.equal(refusedClient.status, 400, refusedClient.text);
    });

    assert.deepEqual(await readOpenSecretRequests(stand.workspaceId), before);
    assert.equal(await prisma.externalServerSecret.count({ where: { server: 'yandex-direct' } }), 0);
    assert.equal(await prisma.oauthClient.count({ where: { server: 'google' } }), 0);
    assert.deepEqual(await getEventsAfter(asOfSeq, { limit: 100 }), []);

    // The journal writes: the row dies with the values landing.
    const saved = await stand.request('POST', `/api/secret-requests/${keys.id}`, { body: { values } });

    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual((await readOpenSecretRequests(stand.workspaceId)).map(row => row.id), [client.id]);

    const savedClient = await stand.request('POST', `/api/secret-requests/${client.id}`, { body: { values: clientValues } });

    assert.equal(savedClient.status, 200, savedClient.text);
    assert.deepEqual(await readOpenSecretRequests(stand.workspaceId), []);
    assert.deepEqual((await prisma.externalServerSecret.findMany({ where: { server: 'yandex-direct' } })).map(row => [row.key, row.value]), [['API_KEY', values.API_KEY]]);
    assert.deepEqual((await prisma.oauthClient.findUnique({ where: { server: 'google' } }))?.clientInformation, clientValues);

    const tail = await getEventsAfter(asOfSeq, { limit: 100 });

    assert.deepEqual(
      tail.map(event => [event.type, event.actor, event.targetThreadId, event.payload]),
      [
        ['secrets.provisioned', 'system', keys.threadId, { requestId: keys.id, server: 'yandex-direct', fields: ['API_KEY'] }],
        ['oauth_client.provisioned', 'system', client.threadId, { requestId: client.id, server: 'google', fields: ['client_id', 'client_secret'] }],
      ],
    );
    // The tail over the snapshot that held both closes both.
    assert.deepEqual(await replayed(asOfSeq, before), {});
    // The values stay out of the log — of every event of the window.
    const logged = JSON.stringify(tail.map(event => event.payload));

    for (const value of [...Object.values(values), ...Object.values(clientValues)]) {
      assert.ok(!logged.includes(value), `${value} in the log`);
    }
  });
});
