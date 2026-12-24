// Agent contract — TYPES ONLY, no runtime values.
//
// The core is an esbuild bundle; dynamic capabilities are native import()s.
// A runtime value imported by both worlds would exist in two copies (bundle +
// ESM cache) — broken instanceof and singletons. So only data and types cross
// the boundary: an agent imports this module via `import type` (after type
// erasure its file has no runtime imports from the core), and core behaviour
// is injected through RunContext. The coordinator implements the same
// contract, but statically, inside src/ — dynamic agents cannot replace it.

import type { StorageBody } from '../files/storage.ts';

export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];

export type JsonObject = {
  [key: string]: JsonValue;
};

// JSON Schema of an agent's input or a domain event payload. Opaque to the
// core: it is handed to the model / validator as-is.
export type JsonSchema = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Event envelope

export type EventActor = 'user' | 'system' | 'agent' | 'task';

export type TaskAuthor = { slug: string; runId: string };

export type CallAuthor =
  | { actor: 'task'; task: TaskAuthor; agentName?: never }
  | { actor: 'agent'; agentName: string; task?: never };

export type Event = {
  seq: bigint;
  id: string; // stable reference (refs, delivery idempotency)
  type: string;
  actor: EventActor;
  agentName: string | null; // set iff actor === 'agent'
  task?: TaskAuthor; // set iff actor === 'task'
  workspaceId: string | null; // workspace; null = installation-level
  threadId: string | null; // author's thread; null = outside threads
  targetThreadId: string | null; // addressee; strictly one hop
  payload: JsonObject;
  schemaVersion: number;
  createdAt: Date;
};

// ---------------------------------------------------------------------------
// Threads

export type ThreadStatus = 'active' | 'completed' | 'failed' | 'cancelled';

// How many threads fall under each status (a listing's filters applied).
export type ThreadCounts = Record<ThreadStatus, number>;

// refs are event ids (Event.id) — the envelope's stable references.
export type ThreadSummary = {
  text: string;
  fileIds?: string[];
  refs?: string[];
};

export type Thread = {
  id: string;
  workspaceId: string;
  parentId: string | null; // null = the workspace's main thread
  agent: string;
  title: string | null;
  // Retrospective self-description (~300 chars) from the thread's own
  // thread.completed; null for threads terminated from outside.
  description: string | null;
  status: ThreadStatus;
  summary: ThreadSummary | null;
  // The project the thread works for, named at spawn; null outside projects.
  projectId: string | null;
  // Spawn-time policy read from the thread's own thread.started (the row
  // does not store it): a headless thread has no user surface — the
  // dialogue is with the parent only, no topic, no web chat input.
  headless: boolean;
  // Spawn-time fact read from thread.started likewise: the thread mirrors a
  // session of a remote agent (RemoteAgentDeclaration) — it has no run in
  // this process, survives restarts and is driven by the remote engine
  // (src/remote). The commands finish/pause/decide exist for it alone.
  remote: boolean;
  // Spawn-time fact read from thread.started likewise: the thread is run on
  // turns (src/harness/turn-run.ts) by an agent without an SDK session
  // (TurnAgentDeclaration). Nothing of it lives outside the log, so it
  // survives a restart as it is: its run rises on the next event addressed
  // to it, and every boot addresses it one (system.restarted).
  turns: boolean;
  createdSeq: bigint;
  terminalSeq: bigint | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NotificationLevel = 'silent' | 'normal' | 'urgent';

// ---------------------------------------------------------------------------
// Content: canonical blocks of agent messages (agent.message payloads,
// send_message) — binary content by fileId reference. A different
// subject from tool results below.

export type ContentBlock =
  | { type: 'text'; text: string }
  // A stored file by reference, with its facts as the sender recorded them
  // (the words of resource_link; src/core/file-blocks.ts writes them from
  // the row): the reader names the attachment from the event itself.
  // History recorded before the facts carries the fileId alone — the
  // reader asks GET /api/files/:fileId/meta for it.
  | { type: 'image'; fileId: string; name?: string; mimeType?: string; size?: number }
  | { type: 'file'; fileId: string; name?: string; mimeType?: string; size?: number }
  | { type: 'resource_link'; uri: string; name?: string; mimeType?: string; size?: number };

// ---------------------------------------------------------------------------
// Tool results: the record is verbatim — a result is the raw MCP answer
// exactly as the server produced it, binary payloads (base64) included.
// Every transformation happens at read time, per projection, under the
// strict rule: structuredContent is primary; content is read only when
// structuredContent is absent.

export type ToolResultContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name?: string; mimeType?: string; size?: number }
  | { type: 'resource'; resource: { uri?: string; mimeType?: string; text?: string; blob?: string } };

export type ToolResult = {
  content?: ToolResultContentBlock[];
  structuredContent?: JsonObject;
  // "The tool answered, albeit with an error" — verbatim from the server; a
  // structured error result is still a result. Breakage of the call itself
  // (transport, unknown tool) is a thrown error instead.
  isError?: boolean;
};

// ---------------------------------------------------------------------------
// Agent declaration

// Reasoning effort of the inner model, one scale for both SDKs: these are the
// Claude Agent SDK levels, and a strict subset of Codex's (which also knows
// minimal/ultra/persistent — not exposed), so a value passes through to either
// backend unchanged. 'high' is the platform default.
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// The local session agent: the whole lifecycle —
// spawn-prompt validation, the SDK session, rendering of incoming events,
// channel binding (user-facing thread vs headless parent dialogue by `headless`),
// the end-of-turn report and abort — is run by the platform.
// The agent supplies only data — plus, when the session needs machinery next
// to it (the designer's browser), an `environment` the platform builds and
// disposes around the session.
export type SessionAgentSpec = {
  // The inner session's system prompt. An agent that runs in one mode states
  // one text. An agent of both modes states two, each whole and written for
  // its mode: in a user-facing thread the session talks to the user, in a
  // headless one — to its operator, the agent that started the thread. The
  // session of a thread gets the text of the thread's mode
  // (sessionInstructions, src/capabilities/agent-catalog.ts).
  instructions: string | Record<AgentMode, string>;
  // Renders the spawn prompt into the session-opening message. Optional: the
  // platform default is the prompt verbatim; declare it only for a genuinely
  // different opening move.
  initialMessage?(prompt: string): string;
  model?: string; // agent-level choice; omit for the SDK default
  effort?: EffortLevel; // reasoning effort; default 'high'
  preset?: 'bridge-only' | 'full'; // see SdkSessionOptions.preset
  // Claude Code Artifacts in the session (Claude agents only); see
  // SdkSessionOptions.artifacts.
  artifacts?: boolean;
  // Codex's built-in image generation in the session (Codex agents only);
  // see SdkSessionOptions.imageGeneration.
  imageGeneration?: boolean;
  // Session working directory; default — the run's stateDir. A function form
  // resolves per run from the calling user's id (e.g. a per-user workbench
  // under data/workspace/<workspaceId>/...); the resolved directory is created
  // before the session starts.
  cwd?: string | ((workspaceId: string) => string);
  // Per-run machinery a declaration cannot express statically (a browser next
  // to the session): built once per run after the working directory exists
  // and before the SDK session starts; its Claude tools have their own MCP server;
  // disposed after the session ends, however it ends. Everything else of the
  // lifecycle stays the platform's.
  environment?(ctx: RunContext, cwd: string): Promise<SessionEnvironment>;
};

export type SessionEnvironment = {
  environmentTools?: SessionEnvironmentTool[]; // tools offered by this Claude environment
  // Facts that exist only once the environment is up (an address, a path),
  // appended to the declaration's instructions for this run; the static
  // prompt names the fact and where it stands.
  instructions?: string;
  dispose?(): Promise<void>;
};

export type AgentMode = 'user' | 'headless';

export type AgentModes = {
  modes: AgentMode[];
  defaultMode: AgentMode;
};

// A node is named by its full catalog name, including each parent on the path.
// Root capabilities can be added or removed individually.
export type CatalogAccess = {
  profile?: string;
  nodes?: string[];
  addRoot?: string[];
  removeRoot?: string[];
};

export type AgentPassport = AgentModes & {
  name: string;
  description: string;
  access: CatalogAccess;
  workspaceDisk?: boolean; // the agent can read and write files in the workbench
  // Only repository children. Remote kinds name their recipients themselves.
  agents?: string[];
  // The most child threads a thread of this agent may have open at once:
  // every active child counts, a waiting one too. `spawn_agent` refuses the
  // start past it; absent — no ceiling.
  maxOpenChildren?: number;
};

export type SessionAgentDeclaration = AgentPassport & {
  icon?: string;
  sdk: 'claude' | 'codex';
  notification?: NotificationLevel; // policy default
  resumable?: boolean; // reserved: thread resume after restart
  session: SessionAgentSpec;
};

// The local agent without an SDK session: Balabash's own harness runs it on
// turns over the installation's LLM backend (src/harness/turn-run.ts) —
// every turn its context is assembled anew from the thread's log. What
// differs between such agents is declared here; every value is read when a
// turn or a prewarm ping needs it, never captured by a run — an agent whose
// settings come from the configuration declares them as getters.
export type TurnAgentSpec = {
  // The role's instructions around the turn contract paragraph of the
  // configured backend (src/harness/turn-port.ts) — part of the prompt-cache
  // head: keep the text byte-stable.
  instructions: (turnContract: string) => string;
  // The thread holds a charter: the pinned text of its task (the newest
  // thread.charter of the thread, src/core/charter.ts) closes the
  // instructions of every turn, whole. The agent writes it with
  // `set_charter`, a capability its passport grants.
  charter: boolean;
  // The model of a turn, and the one a turn is retried on when the backend
  // could not serve the first (null — no retry).
  model: string;
  fallbackModel: string | null;
  // Reasoning effort, where the backend takes one.
  effort: EffortLevel;
  transcript: {
    // Char budget of a rebuilt transcript.
    charLimit: number;
    // Chars the frozen chunks may grow to between rebuilds (explicit prompt
    // cache only).
    maxTotalChars: number;
    // Raw snapshot window in events, taken with a margin: the transcript
    // builder selects from it by char budget, so the effective depth per
    // event class differs.
    historyLimit: number;
  };
  // The bounds of one turn: requests to the model, and the tokens of one
  // response where the backend takes a limit. Past either the turn fails.
  limits: { maxIterations: number; maxOutputTokens: number };
  // How long after the last turn the thread's cached prefix is kept warm
  // with prewarm pings, in milliseconds; 0 disables.
  keepaliveWindowMs: number;
  // The volatile counterpart of the static head, rendered fresh every turn
  // into the prompt's uncached tail (§8.1): the authoritative present of the
  // thread — the time, what is running. Current state lives here, not in
  // the instructions or the function definitions: it must not reset the
  // cache head.
  status: (thread: { workspaceId: string; threadId: string }) => Promise<string>;
};

export type TurnAgentDeclaration = AgentPassport & {
  icon?: string;
  sdk: 'llm';
  notification?: NotificationLevel; // policy default
  turns: TurnAgentSpec;
};

export type AgentDeclaration = SessionAgentDeclaration | TurnAgentDeclaration;

// ---------------------------------------------------------------------------
// A remote agent runs in an external system. The remote engine (src/remote)
// mirrors its session in a Balabash thread through a driver that
// translates the external system into the neutral dialogue vocabulary below.
// Only installation extensions declare them (data/remote-agents/<name>.ts,
// export start(ctx) → RemoteAgentDeclaration); the repository ships none.
// The engine that drives them: src/remote/engine.ts.

export type RemoteAgentDeclaration = AgentModes & {
  // Names of agents or access profiles allowed to start this kind.
  recipients?: string[];
  kind: 'remote';
  name: string; // = the file name; /^[a-z][a-z0-9_]*$/, never a repository agent's name
  description: string; // what the system is and when to start it — read by the spawners
  icon?: string;
  notification?: NotificationLevel; // the thread's default policy, as for every agent
  // The launch parameters the external system knows (harness, model, effort,
  // resources ...): an object JSON Schema whose properties carry description
  // and default; every field optional (no `required`). The spawn verb of the
  // kind takes `options` by this schema — the one exception to "every agent's
  // input is one prompt", for the kinds of extensions only.
  options?: JsonSchema;
  // Installation secrets the driver reads through ctx.secrets (names); the
  // operator provisions them through the secrets form like an external
  // server's — the kind appears among the installation services.
  secrets?: string[];
  driver: RemoteDriver;
};

export type RemoteDriverContext = {
  // The installation secrets of this kind (ExternalServerSecret rows with
  // server = the kind's name); a missing one throws.
  secrets: { get(name: string): Promise<string> };
  // Stored files: open(fileId) streams an attachment into the session;
  // ingest stores a file fetched out of it.
  files: RemoteDriverFilesApi;
};

// Storage access supplied to an installation remote driver.
export type RemoteDriverFilesApi = {
  ingest(input: {
    body: StorageBody;
    workspaceId?: string | null;
    originalFilename?: string | null;
    contentType?: string | null;
    sizeBytes?: number | null;
    scope?: string | null;
  }): Promise<FileRef>;
  get(fileId: string): Promise<FileRef>;
  open(fileId: string): Promise<ReadableStream<Uint8Array>>;
};

// One read of the session since the cursor: the driver's opaque position
// (stored as is, advanced together with the mirror), the phase the session
// is in, and the items in the order of the external system. A driver keeps
// no state beyond the cursor; read is idempotent and has no side effects on
// the other side. The cursor must carry enough for the driver to continue
// from it even when the external system's own cursor lapsed: on such a
// lapse the driver re-reads from the start, skips what the cursor says was
// already handed out, and reports `resynced` (the engine notes it in the
// mirror). Every verb of the driver is bounded in time by the engine (a
// minute); a verb that overruns is an error of that verb, not of the
// thread.
export type RemoteRead = {
  cursor: JsonValue;
  // working — a turn is in flight; idle — the session waits; asking — a
  // question needs a human; gone — the session is irrecoverably lost.
  phase: 'working' | 'idle' | 'asking' | 'gone';
  nextReadInSec?: number; // a hint; the engine clamps it to [5 s, 1 h]
  items: RemoteItem[];
  // The cursor could not be served as it was: the driver re-read from the
  // start and continued from what the cursor said was already handed out —
  // the engine notes the resync in the mirror.
  resynced?: boolean;
};

// The dialogue vocabulary every driver translates into. messageId is OUR
// id of a prompt (RemoteDriver.say / open hand it to the system as the
// message id), so the echo of our own prompt is recognised and not mirrored
// twice; text and output are verbatim — but never base64 blobs (bytes cross
// only through fetchFile) and never secrets; every string is untrusted text
// of the external system.
//
// turn.started.messageId — our id when the turn was opened by our prompt
// (a driver that knows it must hand it over: the closing summary's turn is
// told apart by it; without it the engine takes the first turn opened
// after the summary was asked for).
// text — a WHOLE message of the agent, not a delta: one item is one reply
// (a driver over a streaming system hands the message over once it is
// complete).
export type RemoteItem =
  | { kind: 'turn.started'; turnId: string; messageId?: string }
  | { kind: 'prompt'; messageId?: string; author?: string; text: string }
  | { kind: 'text'; turnId: string; text: string }
  | { kind: 'tool.started'; turnId: string; callId: string; name: string; input: JsonObject }
  | { kind: 'tool.finished'; turnId: string; callId: string; name: string; output: string; isError?: boolean }
  // text — the turn's last reply ('' when none)
  | { kind: 'turn.finished'; turnId: string; outcome: 'completed' | 'failed' | 'stopped'; text: string }
  // terminal — the turn failed; the thread itself never fails for it
  | { kind: 'error'; text: string; terminal: boolean }
  | {
      kind: 'ask.opened';
      askId: string;
      askKind: 'approval' | 'credential' | 'other';
      text: string;
      link?: string;
      options: string[]; // the decisions a human may answer with; [] when only the link resolves it
      expiresAt?: string;
    }
  | { kind: 'ask.closed'; askId: string; outcome: string }
  | { kind: 'artifact'; title: string; uri: string; mimeType?: string };

// The verbs with a side effect on the other side (open, say, answer) may be
// REPEATED by the engine with the same messageId / askId: a crash between
// the verb and its record here replays the verb after the restart. A driver
// makes them idempotent by that id (a prompt already accepted under the
// id is not sent twice; a decision already given is not given again) —
// the external system's own idempotency where it has one, the driver's
// check otherwise.
export type RemoteDriver = {
  // Start a new session with the prompt and the options (by the declared
  // schema); files — attachments of the prompt. ref — the session in the
  // external system (opaque to the core); link — where a human looks at it.
  // messageId is stable for the thread: a repeat opens no second session.
  open(
    ctx: RemoteDriverContext,
    input: { prompt: string; options: JsonObject; files: FileRef[]; messageId: string },
  ): Promise<{ ref: string; link?: string; title?: string }>;
  // Adoption: does the session exist, and how is it called. cursor — where
  // the mirror starts: absent, the whole history of the session is mirrored
  // (every turn and tool call as events of the thread); a driver that
  // would rather start from now hands the position of the present.
  describe(ctx: RemoteDriverContext, ref: string): Promise<{ exists: boolean; link?: string; title?: string; cursor?: JsonValue }>;
  // cursor null = from the beginning.
  read(ctx: RemoteDriverContext, input: { ref: string; cursor: JsonValue | null }): Promise<RemoteRead>;
  say(ctx: RemoteDriverContext, input: { ref: string; text: string; files: FileRef[]; messageId: string }): Promise<void>;
  answer(ctx: RemoteDriverContext, input: { ref: string; askId: string; decision: string }): Promise<void>;
  // Interrupt the turn in flight; the session stays.
  stop(ctx: RemoteDriverContext, ref: string): Promise<void>;
  // A file of the session by path; null when it is not available (the
  // sandbox asleep, the path missing).
  fetchFile?(
    ctx: RemoteDriverContext,
    input: { ref: string; path: string },
  ): Promise<{ body: StorageBody; filename: string; contentType?: string } | null>;
  // The sessions a human may adopt.
  list?(ctx: RemoteDriverContext): Promise<{ ref: string; title: string; link?: string }[]>;
};

export type AgentRun = {
  accept(event: Event): void;
  // Soft stop (thread.interrupt): abort the current turn, keep the run alive
  // and wait for the next message. A no-op when idle.
  interrupt(): void;
  finished: Promise<void>;
};

export type RunContext = {
  parentThreadId: string | null;
  headless: boolean; // mode of this thread, including a resumed one
  // Nobody reads this thread while it works: a headless thread, or one the
  // program of a scheduled task started.
  unattended: boolean;
  threadId: string;
  workspaceId: string;
  signal: AbortSignal;

  // thread.completed → parent. The optional retrospective self-description
  // (title: 2–5 words naming the work; description: ~300 chars) rides the
  // terminal payload and updates the thread row; `project` — the project the
  // work concerned, when the thread names one at its end — replaces the one
  // set at start. `friction` — the thread's note to the developers about
  // what in Balabash got in its way (null: nothing did) — rides the payload
  // too and goes nowhere else: it is read from the log. The terminal of a
  // Claude thread also tells what its session came to (`session` of the
  // payload): the run is completed while the session is still open.
  complete(
    summary: ThreadSummary,
    meta?: { title?: string; description?: string; friction?: string | null; project?: { id: string; slug: string } },
  ): Promise<void>;

  // Deliver the final text to the thread's ordinary interlocutor.
  deliverTurnText(text: string): Promise<void>;

  harness: HarnessApi; // injected core behaviour — instead of base classes
  stateDir: string; // persistent per-agent/per-workspace directory
  // Set when the run continues the thread's session after an app restart
  // (src/capabilities/resume-runs.ts) instead of opening a new one.
  resume?: RunResume;
};

// The continuation of a thread's session after an app restart: the SDK's own
// session to resume (the thread's newest session.sdk), whether a turn was in
// flight when the old process went down (the thread's last session.state was
// `run`).
export type RunResume = {
  sdkSessionId: string;
  interrupted: boolean;
};

// ---------------------------------------------------------------------------
// Injected APIs of a local agent session.

// A tool supplied by the Claude session environment (e.g. Playwright).
export type SessionEnvironmentTool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  // Birth contract, same as every tool of ours: return data or throw.
  handler(args: JsonObject): Promise<JsonValue>;
};

export type SdkSessionOptions = {
  instructions: string; // the inner session's system prompt
  initialMessage: string; // the first user message opening the session
  model?: string; // agent-level choice; omit for the SDK default
  effort?: EffortLevel; // reasoning effort; default 'high'
  environmentTools?: SessionEnvironmentTool[]; // tools offered by this Claude environment
  // 'bridge-only' (default): catalog access with ToolSearch. 'full' unlocks the provider's native tool preset for host
  // work; interpretation is SDK-specific (claude: the claude_code preset plus
  // project settings from cwd; codex sessions are full by construction —
  // Codex's native tools plus the bridge, in the app's isolated CODEX_HOME).
  preset?: 'bridge-only' | 'full';
  cwd?: string; // session working directory; default — the run's stateDir
  // Claude Code Artifacts: the harness's own Artifact tool family (Artifact,
  // ArtifactData, ArtifactComments) publishing to claude.ai under the host's
  // Claude login. Off by default in SDK sessions; the claude backend switches
  // it on per session through the CLI's environment. Ignored by codex.
  artifacts?: boolean;
  // Codex's built-in image generation: the image_gen tool inside exec and the
  // bundled imagegen skill. Off by default — the image_generator agent is the
  // one that draws; other sessions hand image work to it. Ignored by claude.
  imageGeneration?: boolean;
  // Nobody reads this thread while it works: a headless thread reports to its
  // operator with the text that ends a turn, and what it says between its tool
  // calls reaches no one; a thread the program of a scheduled task started
  // has nobody at the screen. The claude backend then switches off the CLI's
  // reminder to say a few words when the session has been silent for a while.
  // Ignored by codex, whose CLI has no such reminder.
  unattended?: boolean;
  // Extra environment variables for the session process, merged over the app
  // process environment (e.g. WORKSPACE_DB — the workspace database path).
  env?: Record<string, string>;
  // Continue this session of the SDK's own store instead of starting a new
  // one (claude: the session id — the transcript the CLI keeps for the
  // session's cwd; codex: the thread id). initialMessage is then the first
  // message of the continuation.
  resume?: string;
};

// What a session says through `turns`: a text of the inner model and where
// its turn stands by it. An element is one of three — a text said on the way
// (`ongoing`), the end of a turn that ran its course (neither flag; the text
// is what the model closed the turn with, empty when it closed it with a
// tool call or said it already), the end of a turn that was cut
// (`interrupted`). A failed turn ends the iteration with a thrown error.
// Only the end of a turn that ran its course is a boundary to act on: there
// the one who runs the session closes the thread whose report was left in
// the turn.
export type SdkTurn = {
  text: string;
  // The turn goes on after this text: a session whose harness gives every
  // message of a turn as it is said (codex) hands it over at once.
  ongoing?: true;
  // The turn was cut short by interrupt(); text is empty — whatever the
  // model produced before the stop already rode the live stream.
  interrupted?: true;
};

export type AgentSdkSession = {
  // Enqueue the next user message; throws after close().
  push(text: string): void;
  // The texts and the ends of the turns, in order; ends after close(),
  // throws on turn failure.
  turns: AsyncIterable<SdkTurn>;
  // Interrupt the turn in flight: the inner model stops, the interrupted turn
  // still closes through `turns` (empty text, `interrupted: true`) and the
  // session stays open for the next push. A no-op when idle; never rejects.
  // Optional — a harness without a soft stop (codex) omits it.
  interrupt?(): Promise<void>;
  // End the input queue and the underlying session. Idempotent.
  close(): void;
};

export type HarnessApi = {
  sdkSession(options: SdkSessionOptions): AgentSdkSession;
};

// The platform's one file reference: the File model's fields without
// the storage internals (bucket/objectKey), dates as ISO 8601 strings — the
// shape is JSON-ready and identical in every tool result of ours. `url` is
// the only ephemeral field: a presigned, time-limited download URL a
// producer adds deliberately. The transcript strips it from historical MCP results.
export type FileRef = {
  id: string;
  workspaceId: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  etag: string | null;
  originalFilename: string | null;
  scope: string | null;
  width: number | null;
  height: number | null;
  uploadedAt: string | null;
  createdAt: string;
  updatedAt: string;
  url?: string;
};
