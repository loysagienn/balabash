// GET /api/snapshot — the console's starting state: the server-side
// projections of the workspace, read after stamping the log position they
// are at least as fresh as. The client hydrates its store from this and
// continues with the event stream from asOfSeq: anything written while the
// projections were being read arrives again through the tail (reducers are
// idempotent by seq), nothing is skipped.
//
// Everything here is derivable from events — the invariant that lets the
// tail keep it fresh. Measurements (telemetry, file listings, usage) are
// not in the snapshot; they have their own endpoints.

import { Prisma } from '../../prisma-generated/client.ts';
import { prisma } from '../db/client.ts';
import type { Event, JsonObject, Thread } from '../core/contract.ts';
import { SYSTEM_EXCEPTION, SYSTEM_RESTART_COMPLETED, SYSTEM_RESTART_REQUESTED, toEvent } from '../core/envelope.ts';
import { SESSION_VIEW_TYPES, foldSession } from '../projections/session.ts';
import { startedModel } from '../projections/last-model.ts';
import type { SessionView } from '../projections/session.ts';
import { listThreadEvents } from '../core/events.ts';
import { getLatestTerminalThread, getThread, listThreads } from '../core/threads.ts';
import { readThreadWindow } from './thread-window.ts';
import { listProjects, projectView } from '../projects/store.ts';
import { listApps } from '../apps/management.ts';
import { publicAppsBase } from '../apps/urls.ts';
import { taskView } from '../schedule/view.ts';
import { connectionView, listProvisionedOauthClients, listWorkspaceConnections } from '../capabilities/connections/index.ts';
import { listAccountServices } from '../capabilities/connections/services.ts';
import { readOpenSecretRequests } from '../capabilities/secret-requests.ts';
import { declaredNodes, getAgents, isRemoteAgent, isTurnAgent, startable } from '../capabilities/agent-catalog.ts';
import { installationNamesFor } from '../tree/index.ts';
import { coordinator } from '../../agents/access.ts';
import { DEFAULT_EFFORT } from '../harness/default-effort.ts';
import { getLlmBackend } from '../harness/openai/backend.ts';
import { config } from '../config/index.ts';
import type { RemoteAgentDeclaration, SessionAgentDeclaration, TurnAgentDeclaration } from '../core/contract.ts';
import type { AgentView, ConnectionView, MeResponse, ServiceView, SnapshotResponse, TaskView, SystemLogKind, SystemLogResponse } from './contract.ts';

export { SNAPSHOT_THREAD_WINDOW } from './thread-window.ts';

// The newest system.* events the snapshot carries; the console's system
// domain keeps as many (store/system/reducer.ts, KEEP).
export const SYSTEM_LOG_KEEP = 50;
export const SYSTEM_LOG_TYPES = [SYSTEM_EXCEPTION, SYSTEM_RESTART_REQUESTED, SYSTEM_RESTART_COMPLETED] as const;

async function readHeadSeq(): Promise<bigint> {
  const { _max } = await prisma.event.aggregate({ _max: { seq: true } });

  return _max.seq ?? 0n;
}

// The sessions behind the active threads of the window: the newest
// session.state, session.context, session.started and session.fallback of
// each (the model and effort the rail names), folded in seq order like the
// console folds the tail (src/projections/session.ts) — the newest fallback
// may be the previous session's, older than the newest start, and then the
// start wins. A thread without session events has no entry — the client
// derives a state from the thread then.
async function readSessions(threads: Thread[]): Promise<Record<string, SessionView>> {
  const activeIds = threads.filter(thread => thread.status === 'active').map(thread => thread.id);
  const sessions: Record<string, SessionView> = {};

  if (!activeIds.length) {
    return sessions;
  }

  const rows = await prisma.$queryRaw<Array<{ threadId: string; type: string; payload: JsonObject; seq: bigint }>>`
    SELECT DISTINCT ON (thread_id, type) thread_id AS "threadId", type, payload, seq
    FROM events
    WHERE thread_id IN (${Prisma.join(activeIds)}) AND type IN (${Prisma.join([...SESSION_VIEW_TYPES])})
    ORDER BY thread_id, type, seq DESC`;

  rows.sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));

  for (const row of rows) {
    const view = foldSession(sessions[row.threadId] ?? null, row.type, row.payload);

    if (view) {
      sessions[row.threadId] = view;
    }
  }

  return sessions;
}

// The newest message of the main thread's feed — a user.message or an
// agent.message authored in it or addressed to it, the feed's own selection
// (src/core/events.ts listThreadEvents) — for its pinned row in the Threads
// list before the thread is opened. Null while the thread has none.
export async function readMainLastMessage(mainThreadId: string | null): Promise<Event | null> {
  if (mainThreadId === null) {
    return null;
  }

  const [message] = await listThreadEvents(mainThreadId, { types: ['user.message', 'agent.message'], limit: 1 });

  return message ?? null;
}

// The system's own events as the stream shows them to this workspace —
// its own and the installation-level ones (workspaceId null: a restart
// completed for no thread, an exception outside a workspace) — the newest
// SYSTEM_LOG_KEEP in seq order. The console's system domain folds the
// tail by the same rule (store/system/reducer.ts).
// The types a kind of the log page names (contract: SystemLogKind).
export function systemLogTypes(kind: SystemLogKind | undefined): string[] {
  return kind === 'restart' ? [SYSTEM_RESTART_REQUESTED, SYSTEM_RESTART_COMPLETED] : kind === 'exception' ? [SYSTEM_EXCEPTION] : [...SYSTEM_LOG_TYPES];
}

// A page of the same log for "Show more": the newest `limit` events of the
// kind before `before` (every one when null), in seq order, with the count
// of every event of the kind the workspace may see.
export async function readSystemLogPage(workspaceId: string, kind: SystemLogKind | undefined, before: bigint | null, limit: number): Promise<SystemLogResponse> {
  const where = { type: { in: systemLogTypes(kind) }, OR: [{ workspaceId }, { workspaceId: null }] };
  const [rows, total] = await Promise.all([
    prisma.event.findMany({ where: { ...where, ...(before === null ? {} : { seq: { lt: before } }) }, orderBy: { seq: 'desc' }, take: limit }),
    prisma.event.count({ where }),
  ]);

  return { events: rows.reverse().map(toEvent), total };
}

export async function readSystemLog(workspaceId: string): Promise<Event[]> {
  const rows = await prisma.event.findMany({
    where: { type: { in: [...SYSTEM_LOG_TYPES] }, OR: [{ workspaceId }, { workspaceId: null }] },
    orderBy: { seq: 'desc' },
    take: SYSTEM_LOG_KEEP,
  });

  return rows.reverse().map(toEvent);
}

async function readTasks(workspaceId: string, now: Date): Promise<TaskView[]> {
  const rows = await prisma.scheduledTask.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });

  return rows.map(row => taskView(row, now));
}

async function readConnections(workspaceId: string): Promise<ConnectionView[]> {
  return (await listWorkspaceConnections(workspaceId)).map(connectionView);
}

// The catalog of connectable services, with whether a manual OAuth client
// is in place.
async function readServices(): Promise<ServiceView[]> {
  const servers = listAccountServices();
  const provisioned = await listProvisionedOauthClients();

  return servers.map(server => ({
    name: server.name,
    description: server.description || null,
    multiAccount: server.identityProbe !== null,
    manualClient: server.clientRegistration === 'manual',
    clientProvisioned: server.clientRegistration !== 'manual' || provisioned.has(server.name),
  }));
}

// The model each agent's newest session started with: the model of the
// agent's latest session.started in this workspace (the Claude journal
// writes it; Codex sessions have no such event). One DISTINCT ON over the
// session.started rows of the log (the (type, seq) index), the newest row's
// payload read by startedModel (src/projections/last-model.ts) — an agent
// whose newest start names no model is left without one. The tail keeps it
// fresh: the console's agents reducer folds session.started by the same
// rule (the stand test replays the tail over the snapshot and compares).
async function readLastModels(workspaceId: string): Promise<Map<string, string | null>> {
  const rows = await prisma.$queryRaw<Array<{ agentName: string | null; payload: JsonObject }>>`
    SELECT DISTINCT ON (agent_name) agent_name AS "agentName", payload
    FROM events
    WHERE workspace_id = ${workspaceId} AND type = 'session.started' AND agent_name IS NOT NULL
    ORDER BY agent_name, seq DESC`;
  const models = new Map<string, string | null>();

  for (const row of rows) {
    if (row.agentName) {
      models.set(row.agentName, startedModel(row.payload));
    }
  }

  return models;
}

// A remote kind runs in the external system with its own model and tools.
function remoteAgentView(agent: RemoteAgentDeclaration): AgentView {
  return {
    name: agent.name,
    description: agent.description,
    icon: agent.icon ?? null,
    sdk: 'remote',
    nodes: [],
    agents: startable(agent.name).map(child => child.name),
    modes: agent.modes,
    defaultMode: agent.defaultMode,
    notification: agent.notification ?? null,
    model: null,
    effort: null,
    defaultEffort: null,
    lastModel: null,
  };
}

function agentView(agent: SessionAgentDeclaration, lastModel: string | null): AgentView {
  return {
    name: agent.name,
    description: agent.description,
    icon: agent.icon ?? null,
    sdk: agent.sdk,
    nodes: [...declaredNodes(agent), ...installationNamesFor(agent)],
    agents: startable(agent.name).map(child => child.name),
    modes: agent.modes,
    defaultMode: agent.defaultMode,
    notification: agent.notification ?? null,
    model: agent.session.model ?? null,
    effort: agent.session.effort ?? null,
    // Both SDK sessions run with the platform default when the declaration
    // names no effort (src/harness/default-effort.ts).
    defaultEffort: DEFAULT_EFFORT,
    lastModel,
  };
}

// The engine of an agent that runs on turns: the API of the installation's
// LLM backend its turns go to.
function turnEngine(): 'openai' | 'anthropic' {
  return getLlmBackend().kind === 'anthropic' ? 'anthropic' : 'openai';
}

// An agent run on turns: its model and effort are its declaration's, and it
// journals no SDK session.
function turnAgentView(agent: TurnAgentDeclaration): AgentView {
  return {
    name: agent.name,
    description: agent.description,
    icon: agent.icon ?? null,
    sdk: turnEngine(),
    nodes: [...declaredNodes(agent), ...installationNamesFor(agent)],
    agents: startable(agent.name).map(child => child.name),
    modes: agent.modes,
    defaultMode: agent.defaultMode,
    notification: agent.notification ?? null,
    model: agent.turns.model,
    effort: agent.turns.effort,
    defaultEffort: null,
    lastModel: null,
  };
}

// The main thread runs the configured API model and journals no SDK session.
function coordinatorView(): AgentView {
  return {
    name: coordinator.name,
    description: coordinator.description,
    icon: null,
    sdk: turnEngine(),
    nodes: [...declaredNodes(coordinator), ...installationNamesFor(coordinator)],
    agents: startable(coordinator.name).map(agent => agent.name),
    modes: coordinator.modes,
    defaultMode: coordinator.defaultMode,
    notification: null,
    model: config.mainModel,
    effort: null,
    defaultEffort: null,
    lastModel: null,
  };
}

// The agents as the console's catalog shows them: the coordinator first,
// then the catalog by name (getAgents sorts), each with the model its
// newest session ran on.
export async function readAgents(workspaceId: string): Promise<AgentView[]> {
  const catalog = getAgents();
  const lastModels = await readLastModels(workspaceId);

  return [
    coordinatorView(),
    ...catalog.map(agent => {
      if (isRemoteAgent(agent)) {
        return remoteAgentView(agent);
      }

      return isTurnAgent(agent) ? turnAgentView(agent) : agentView(agent, lastModels.get(agent.name) ?? null);
    }),
  ];
}

export async function buildSnapshot(workspaceId: string, readMe: () => Promise<MeResponse>): Promise<SnapshotResponse> {
  // The stamp first, the projections after: the tail from asOfSeq may
  // overlap with what the projections already reflect, never miss anything.
  // `me` is a projection too (settings.updated changes its names), so it is
  // read here, after the stamp — not by the caller before it.
  const asOfSeq = await readHeadSeq();
  const now = new Date();
  const me = await readMe();

  const [threads, mainLastMessage, projects, apps, tasks, connections, secretRequests, agents, systemLog] = await Promise.all([
    readThreadWindow(workspaceId, me.mainThreadId, { list: listThreads, get: getThread, latestTerminal: getLatestTerminalThread }),
    readMainLastMessage(me.mainThreadId),
    listProjects(workspaceId),
    listApps(workspaceId),
    readTasks(workspaceId, now),
    readConnections(workspaceId),
    readOpenSecretRequests(workspaceId),
    readAgents(workspaceId),
    readSystemLog(workspaceId),
  ]);
  const sessions = await readSessions(threads);

  return {
    asOfSeq,
    me,
    threads,
    mainLastMessage,
    sessions,
    projects: projects.map(projectView),
    apps: { apps, publicAppsBase: publicAppsBase() },
    tasks,
    connections,
    services: await readServices(),
    secretRequests,
    agents,
    systemLog,
  };
}
