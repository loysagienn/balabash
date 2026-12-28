// The demo workspace every console frame of the landing shows: one person's
// installation at work — the same projects, apps, agents and threads on
// every screen, as the server would describe them. Times are told from the
// moment the page is opened: the console counts "7 min ago" itself.
//
// Three things make the workspace, each as the console takes it:
//   workspaceSnapshot — the store's first load: the registry (projects,
//     apps, agents, tasks, connections), the threads and their sessions,
//     what awaits the user (the bell's count and the dot on Connections are
//     read from the connections and the open requests for credentials);
//   workspaceEvents — the tail since the snapshot: what each thread at work
//     did last, the words under its title in a list;
//   workspaceQueries — the second data layer every screen reads through the
//     shell: the facts of the system (the sidebar's footer). The plan limits
//     (limits) are read by the cards of Home and System alone.

import type {
  AgentView,
  AppListingView,
  ConnectionView,
  LimitsResponse,
  MeResponse,
  OpenSecretRequestView,
  ProjectView,
  SnapshotResponse,
  SystemResponse,
  TaskView,
} from '../../api/contract.ts';
import type { Event, Thread } from '../../core/contract.ts';
import { SYSTEM_KEY } from '../../console/lib/query/system.ts';
import type { SessionView } from '../../projections/session.ts';

export const WORKSPACE = 'demo';
export const MAIN = 'main';
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Sizes as the machine's facts count them: decimal units.
export const KB = 1000;
export const MB = 1000 * KB;
export const GB = 1000 * MB;

// The agent of the main thread, as the page names it.
export const MAIN_AGENT = 'supervisor';

export const ME: MeResponse = { workspaceId: WORKSPACE, workspaceName: 'Personal', mainThreadId: MAIN, user: { userId: 'vladimir', displayName: 'Vladimir' } };

export type Clock = { now: number; ago: (ms: number) => Date; ahead: (ms: number) => Date };

export function clock(now = Date.now()): Clock {
  return { now, ago: ms => new Date(now - ms), ahead: ms => new Date(now + ms) };
}

// A moment by the wall clock: `days` days before today, at hours:minutes of
// the reader's own time — "yesterday, 18:40" whenever the page is opened.
export function dayAt(at: Clock, days: number, hours: number, minutes: number): Date {
  const now = new Date(at.now);

  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hours, minutes);
}

export function project(at: Clock, id: string, title: string, description: string, updated: number): ProjectView {
  return { id, title, slug: id, description, archived: false, archivedAt: null, createdAt: at.ago(90 * DAY), updatedAt: at.ago(updated) };
}

// A project put away: archived `archived` ago, untouched since.
export function archivedProject(at: Clock, id: string, title: string, description: string, archived: number): ProjectView {
  return { ...project(at, id, title, description, archived), archived: true, archivedAt: at.ago(archived), createdAt: at.ago(archived + 120 * DAY) };
}

// A thread that ended with a summary: from `started` to `ended`.
export function completedThread(id: string, agent: string, title: string, projectId: string | null, started: Date, ended: Date, seq: bigint, summary: string, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    workspaceId: WORKSPACE,
    parentId: MAIN,
    agent,
    title,
    description: null,
    status: 'completed',
    summary: { text: summary },
    projectId,
    headless: false,
    remote: false,
    turns: false,
    createdSeq: seq,
    terminalSeq: seq + 30n,
    createdAt: started,
    updatedAt: ended,
    ...extra,
  };
}

// An account of a connected service.
export function connection(at: Clock, id: string, server: string, displayName: string, status: 'connected' | 'reauthorization_required', updated: number): ConnectionView {
  return { id, server, accountKey: 'default', displayName, status, identity: null, scope: null, threadId: null, createdAt: at.ago(60 * DAY), updatedAt: at.ago(updated) };
}

// A scheduled task: a program on a cron, or a one-time note (`cron` null) due at `next`.
export function task(at: Clock, slug: string, name: string, description: string, cron: string | null, next: number, createdBy: string): TaskView {
  return {
    id: `task-${slug}`,
    slug,
    name,
    description,
    kind: cron === null ? 'note' : 'program',
    cron,
    at: cron === null ? at.ahead(next) : null,
    note: cron === null ? description : null,
    code: cron === null ? null : 'return null;',
    timeoutMs: cron === null ? null : 10 * MINUTE,
    wake: true,
    createdBy,
    createdAt: at.ago(30 * DAY),
    nextRunAt: at.ahead(next),
  };
}

export function thread(at: Clock, id: string, agent: string, title: string | null, projectId: string | null, started: number, seq: bigint, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    workspaceId: WORKSPACE,
    parentId: MAIN,
    agent,
    title,
    description: null,
    status: 'active',
    summary: null,
    projectId,
    headless: false,
    remote: false,
    turns: false,
    createdSeq: seq,
    terminalSeq: null,
    createdAt: at.ago(started),
    updatedAt: at.ago(started),
    ...extra,
  };
}

export function session(state: SessionView['state'], used: number, model: string, effort: string | null = null): SessionView {
  return { state, context: { used, max: 200_000 }, started: { model, effort } };
}

// The console's host of the demo installation: the owner page the server
// names for an app (the frame itself may be drawn on any host).
export const CONSOLE_HOST = 'https://console.balabash.app';

export function app(path: string, name: string, description: string, slug: string | null, manifestError: string | null = null): AppListingView {
  return { path, name, description, slug, manifestError, ownerUrl: `${CONSOLE_HOST}/apps/${path}` };
}

export function agent(name: string, sdk: AgentView['sdk'], description: string, extra: Partial<AgentView> = {}): AgentView {
  return {
    name,
    description,
    icon: null,
    sdk,
    nodes: [],
    agents: [],
    notification: null,
    model: null,
    effort: null,
    defaultEffort: null,
    lastModel: null,
    modes: ['user'],
    defaultMode: 'user',
    ...extra,
  };
}

// An event of the log in its envelope; `seq` orders the feed.
export function event(seq: bigint, type: string, at: Date, partial: Partial<Event> = {}): Event {
  return {
    seq,
    id: `ev-${seq}`,
    actor: 'agent',
    agentName: null,
    workspaceId: WORKSPACE,
    threadId: null,
    targetThreadId: null,
    payload: {},
    schemaVersion: 1,
    createdAt: at,
    type,
    ...partial,
  };
}

// The seq the snapshot stands at; the events of a frame's feed come after it.
export const AS_OF_SEQ = 1000n;

export function workspaceSnapshot(at: Clock, extra: Partial<SnapshotResponse> = {}): SnapshotResponse {
  // Nine in work, three archived; Home lists the most recently touched.
  const projects = [
    { ...project(at, 'renovation', 'Renovation', 'Apartment on Petrogradsky: estimate, contractors, work schedule.', 7 * MINUTE), createdAt: at.ago(55 * DAY) },
    project(at, 'balabash', 'Balabash', 'Building Balabash itself: web UI, agents, infrastructure', 12 * MINUTE),
    project(at, 'caloriu', 'Caloriu', 'Calorie tracker app: ads, analytics, releases', 58 * MINUTE),
    project(at, 'kitesurfing', 'Kitesurfing', 'Spots, wind forecasts, trip planning', 3 * DAY),
    project(at, 'taxes', 'Taxes', 'Tax return, deductions and the paperwork behind them', 5 * DAY),
    project(at, 'reading', 'Reading list', 'Books and long reads: notes and summaries', 6 * DAY),
    project(at, 'home-network', 'Home network', 'Router, NAS and backups at home', 12 * DAY),
    project(at, 'japan-trip', 'Japan trip', 'Two weeks in spring: route, bookings, budget', 19 * DAY),
    project(at, 'health', 'Health', 'Check-ups, lab results and the training log', 26 * DAY),
    archivedProject(at, 'car', 'Car purchase', 'Shortlist, test drives, insurance quotes', 40 * DAY),
    archivedProject(at, 'conference-talk', 'Conference talk', 'Slides and notes for the spring meetup', 75 * DAY),
    archivedProject(at, 'moving', 'Moving', 'Movers, boxes and the address changes', 140 * DAY),
  ];

  // The threads at work, in the order Home lists them (newest createdSeq
  // first), and what the Renovation project keeps of the finished ones: a
  // manager's thread with its three children, a thread of the main agent.
  const estimateStart = dayAt(at, 1, 11, 20);
  const emailsStart = dayAt(at, 3, 10, 2);
  const threads = [
    thread(at, MAIN, MAIN_AGENT, null, null, 200 * DAY, 1n, { parentId: null }),
    thread(at, 't-ads', 'browser', 'Google Ads: September report export', 'caloriu', 58 * MINUTE, 940n),
    thread(at, 't-slug', 'engineer', 'Mini-apps: publishing by slug', 'balabash', 2 * HOUR + 36 * MINUTE, 910n),
    thread(at, 't-screens', 'designer', 'Web UI: screens', 'balabash', 20 * HOUR + 41 * MINUTE, 700n),
    thread(at, 't-inbox', 'gardener', 'Inbox review: Renovation', 'renovation', 7 * MINUTE, 640n, { headless: true }),
    completedThread(
      't-estimate',
      'manager',
      'Renovation estimate: reconciling contractors',
      'renovation',
      estimateStart,
      new Date(estimateStart.getTime() + 65 * MINUTE),
      520n,
      'Reconciled three estimates; ₽84,000 discrepancy on electrical — question sent to the contractor.',
    ),
    ...['Electrical', 'Plumbing', 'Tiling'].map((trade, i) =>
      completedThread(
        `t-estimate-${trade.toLowerCase()}`,
        'browser',
        `${trade} estimate: contractor portal`,
        null,
        new Date(estimateStart.getTime() + (4 + 3 * i) * MINUTE),
        new Date(estimateStart.getTime() + (19 + 9 * i) * MINUTE),
        522n + BigInt(i),
        `${trade} estimate downloaded and read into the comparison table.`,
        { parentId: 't-estimate', headless: true, terminalSeq: 536n + BigInt(i) },
      ),
    ),
    completedThread(
      't-emails',
      MAIN_AGENT,
      'Sort contractor emails',
      'renovation',
      emailsStart,
      new Date(emailsStart.getTime() + 12 * MINUTE),
      310n,
      'Two emails: the electrical work moved a week later, the tile invoice saved to estimates/.',
    ),
  ];

  const sessions: Record<string, SessionView> = {
    't-ads': session('act', 82_000, 'claude-sonnet-5'),
    't-slug': session('run', 124_000, 'claude-fable-5', 'high'),
    't-screens': session('wait', 36_000, 'claude-fable-5'),
    't-inbox': session('run', 18_000, 'claude-sonnet-5'),
  };

  const apps = [
    app('apps/kcal', 'Calorie tracker', 'Food diary with macro counting', 'kcal'),
    app('apps/caloriu-ads', 'Caloriu ads dashboard', 'Spend, clicks and installs per Google Ads campaign', 'caloriu-ads'),
    app('renovation/app', 'Renovation checklist', 'Renovation stages, contractors and payments', null),
    app('apps/shopping', 'Shopping list', 'Shared list with checkmarks', null),
    app('apps/wind', 'Spot wind', 'Weekly wind forecast for kitesurfing', null, 'endpoints.forecast: unknown parameter :spot'),
  ];

  const agents = [
    agent(MAIN_AGENT, 'openai', 'Owns the main thread: answers directly, operates tools, starts every other agent with a brief.'),
    agent('manager', 'claude', 'General-purpose executor over the connected integrations.'),
    agent('engineer', 'claude', 'Software engineering on the host: shell, files, git.'),
    agent('architect', 'claude', 'Architectural reasoning and audits. Advises, never implements.'),
    agent('designer', 'claude', 'Interface design in Claude Design.'),
    agent('browser', 'claude', 'Operates a real browser under step-by-step instructions.', { modes: ['headless'], defaultMode: 'headless' }),
    agent('gardener', 'codex', 'Keeps the project libraries in order.', { modes: ['headless'], defaultMode: 'headless' }),
  ];

  const tasks = [
    task(at, 'mail-sync', 'Mail sync', 'New mail into the inbox of the project it belongs to', '*/30 * * * *', 22 * MINUTE, 'engineer'),
    task(at, 'disk-check', 'Disk check', 'Free space on the host; a warning under 15%', '0 */6 * * *', HOUR + 22 * MINUTE, 'engineer'),
    task(at, 'inbox-review', 'Project inbox review', 'The gardener goes through every project inbox', '0 23 * * *', 6 * HOUR + 22 * MINUTE, MAIN_AGENT),
    task(at, 'db-backup', 'DB backup', 'A dump of the database to the file storage, 14 copies kept', '0 4 * * *', 11 * HOUR + 22 * MINUTE, 'engineer'),
    task(at, 'morning-digest', 'Morning digest', 'What happened overnight and what the day holds', '0 9 * * 1-5', 16 * HOUR + 22 * MINUTE, MAIN_AGENT),
    task(at, 'ads-report', 'Ads report', 'Last week of the Caloriu campaigns in one table', '0 10 * * 1', 4 * DAY + 17 * HOUR, 'manager'),
    task(at, 'call-electrician', 'Call the electrician', 'Ask about the moved date and the revised estimate', null, 5 * DAY + 17 * HOUR, MAIN_AGENT),
  ];

  // What awaits the user — the bell counts three: an account to sign in to
  // again (the dot on Connections) and two open requests for credentials.
  const connections = [
    connection(at, 'c-google', 'google', 'Google', 'connected', 20 * DAY),
    connection(at, 'c-github', 'github', 'GitHub', 'connected', 34 * DAY),
    connection(at, 'c-ads', 'google-ads', 'Google Ads', 'reauthorization_required', 58 * MINUTE),
    connection(at, 'c-todoist', 'todoist', 'Todoist', 'connected', 9 * DAY),
  ];

  const secretRequests: OpenSecretRequestView[] = [
    { id: 'r-store', kind: 'external-secrets', server: 'app-store-connect', fields: ['ISSUER_ID', 'KEY_ID', 'PRIVATE_KEY'], threadId: null, agent: 'engineer', requestedAt: at.ago(DAY + 2 * HOUR) },
    { id: 'r-wind', kind: 'external-secrets', server: 'wind-forecast', fields: ['FORECAST_API_KEY'], threadId: null, agent: 'engineer', requestedAt: at.ago(3 * HOUR + 10 * MINUTE) },
  ];

  return {
    asOfSeq: AS_OF_SEQ,
    me: ME,
    threads,
    mainLastMessage: null,
    sessions,
    projects,
    apps: { apps, publicAppsBase: 'https://balabash.app' },
    tasks,
    connections,
    services: [],
    secretRequests,
    agents,
    systemLog: [],
    ...extra,
  };
}

// The tail since the snapshot, in seq order: the last action of every
// thread at work — a progress note or a tool the session started — which a
// thread list shows under the title ("npm run build", "Edit journal.md").
// The seqs stand apart from a frame's own feed, which starts at AS_OF_SEQ + 1.
export const TAIL_SEQ = AS_OF_SEQ + 9000n;

export function workspaceEvents(at: Clock): Event[] {
  const tool = (seq: bigint, threadId: string, agentName: string, ago: number, name: string, input: Event['payload']) =>
    event(seq, 'session.tool.started', at.ago(ago), { threadId, agentName, payload: { toolUseId: `tool-${seq}`, name, input } });
  const progress = (seq: bigint, threadId: string, agentName: string, ago: number, text: string) =>
    event(seq, 'thread.progress', at.ago(ago), { threadId, agentName, targetThreadId: MAIN, payload: { text } });

  return [
    progress(TAIL_SEQ + 1n, 't-screens', 'designer', 14 * MINUTE, 'awaiting message'),
    progress(TAIL_SEQ + 2n, 't-ads', 'browser', 6 * MINUTE, 'waiting for 2FA code'),
    tool(TAIL_SEQ + 3n, 't-slug', 'engineer', 2 * MINUTE, 'Bash', { command: 'npm run build', description: 'Build the app' }),
    tool(TAIL_SEQ + 4n, 't-inbox', 'gardener', MINUTE, 'Edit', { file_path: 'renovation/journal.md' }),
  ];
}

// The plan limits of both accounts (GET /api/limits), as Home and System read them.
export function limits(at: Clock): LimitsResponse {
  return {
    claude: {
      limits: {
        measuredAt: at.ago(7 * MINUTE),
        subscriptionType: 'max',
        available: true,
        windows: [
          { kind: 'five_hour', model: null, utilization: 47, resetsAt: at.ahead(HOUR + 22 * MINUTE), status: 'allowed' },
          { kind: 'seven_day', model: null, utilization: 81, resetsAt: at.ahead(4 * DAY), status: 'allowed_warning' },
          { kind: 'seven_day_opus', model: 'opus', utilization: 100, resetsAt: at.ahead(4 * DAY), status: 'rejected' },
        ],
        overage: { enabled: true, inUse: true, usedCredits: null, monthlyLimit: null, utilization: null, currency: null },
      },
      lastFailure: null,
      liveSessions: 2,
      lastSessionAt: at.ago(MINUTE),
    },
    codex: {
      limits: {
        measuredAt: at.ago(8 * MINUTE),
        planType: 'plus',
        windows: [
          { bucket: null, kind: 'primary', windowMinutes: 300, utilization: 12, resetsAt: at.ahead(2 * HOUR + 32 * MINUTE) },
          { bucket: null, kind: 'secondary', windowMinutes: 7 * 24 * 60, utilization: 34, resetsAt: at.ahead(2 * DAY) },
        ],
        buckets: [],
        credits: { has: false, unlimited: false, balance: null },
        resetCredits: null,
      },
      lastFailure: null,
      signedOut: false,
    },
  };
}

// The restart in the way: the engineer asked for one and the window waits
// for the threads at work. The system's log holds the request as an event
// (system.ts), the facts name it by its seq.
export const PENDING_RESTART = { seq: 990, ago: 33 * MINUTE, reason: 'Mini-apps: publishing by slug', requestedBy: 'engineer', threadId: 't-slug' };

// The bytes received per minute over the last hour: a quiet line with two
// swells, the same on every opening.
function inboundPerMinute(): number[] {
  return Array.from({ length: 60 }, (_, i) => Math.round((0.55 + 0.3 * Math.sin(i / 4.5) + 0.15 * Math.sin(i * 1.9)) * 72 * MB));
}

// The facts of the system (GET /api/system): the machine, the process and
// what runs in it — one measurement for the footer of the shell, the
// summaries of Home and of a project's files, and the System screen.
export function systemFacts(at: Clock): SystemResponse {
  const uptime = 16 * HOUR + 17 * MINUTE;

  return {
    at: at.ago(0),
    machine: {
      uptimeSeconds: (12 * DAY + 4 * HOUR) / 1000,
      cpu: { cores: 8, perCore: [22, 9, 31, 6, 14, 8, 17, 5], loadAvg: [0.42, 0.51, 0.48] },
      memory: { totalBytes: 16 * GB, usedBytes: 9.8 * GB, swapTotalBytes: 8 * GB, swapUsedBytes: 0.3 * GB },
      disk: { totalBytes: 200 * GB, usedBytes: 131.2 * GB, freeBytes: 68.8 * GB },
      network: { inBytesPerSecond: 1.2 * MB, outBytesPerSecond: 0.3 * MB, inboundPerMinute: inboundPerMinute() },
    },
    process: {
      commit: '3f9c21e',
      branch: 'main',
      dirty: false,
      builtAt: at.ago(uptime + MINUTE),
      checkout: { commit: '3f9c21e', branch: 'main' },
      pid: 1423,
      node: 'v24.8.0',
      startedAt: at.ago(uptime),
      uptimeSeconds: uptime / 1000,
      rssBytes: 412 * MB,
      heapUsedBytes: 187 * MB,
      liveSessions: 4,
      runningPrograms: 1,
    },
    database: { available: true, sizeBytes: 2.4 * GB, error: null, local: false },
    fileStorage: { kind: 'local', bytes: 41 * GB },
    fileArea: {
      measuredAt: at.ago(4 * MINUTE),
      files: 2_418,
      bytes: 1.2 * GB,
      folders: {
        apps: { files: 96, bytes: 4 * MB },
        balabash: { files: 1_204, bytes: 540 * MB },
        caloriu: { files: 612, bytes: 310 * MB },
        health: { files: 39, bytes: 12 * MB },
        'home-network': { files: 18, bytes: 2 * MB },
        'japan-trip': { files: 57, bytes: 31 * MB },
        kitesurfing: { files: 148, bytes: 190 * MB },
        reading: { files: 41, bytes: 35 * MB },
        renovation: { files: 31, bytes: 48 * MB },
        taxes: { files: 64, bytes: 22 * MB },
      },
      complete: true,
      unreadable: 0,
    },
    restart: {
      pending: {
        seq: PENDING_RESTART.seq,
        own: true,
        reason: PENDING_RESTART.reason,
        requestedAt: at.ago(PENDING_RESTART.ago),
        requestedBy: PENDING_RESTART.requestedBy,
        threadId: PENDING_RESTART.threadId,
        waiting: {
          threads: [
            { id: 't-screens', title: 'Web UI: screens', agent: 'designer' },
            { id: 't-slug', title: 'Mini-apps: publishing by slug', agent: 'engineer' },
          ],
          otherThreads: 2,
          secretaryTurn: false,
          programWork: false,
          remoteWork: false,
          deliveryWork: false,
          logQuiet: false,
        },
      },
    },
  };
}

// The second data layer of every frame: what the shell itself reads.
export function workspaceQueries(at: Clock): Array<{ key: readonly unknown[]; data: unknown }> {
  return [{ key: SYSTEM_KEY, data: systemFacts(at) }];
}
