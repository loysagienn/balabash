// The transcript: turns a slice of a thread's event log into the prompt of
// the agent that runs the thread on turns (the secretary's main thread).
// Port of the legacy runner/transcript with new renderers: canonical
// thread-aware types, "who speaks" from the envelope actor and the identity
// in payload. The send-pair collapse and agentRunId machinery of the legacy
// version are gone by construction (design doc §1).
//
// Principles: events are never merged into one entry, only skipped whole;
// length is bounded by two mechanisms — a per-string limit decaying with
// depth into history, and a total char budget accumulated from the newest
// events. The format is worked out one event type at a time: a covered type
// has a renderer, uncovered ones spill into the envelope via the flat
// default.
//
// No internal module imports: the file must stay runnable standalone for
// transcript debugging scripts.

type TranscriptEvent = {
  seq: number | bigint;
  type: string;
  actor: string;
  task?: { slug: string; runId: string };
  agentName: string | null;
  threadId: string | null;
  targetThreadId: string | null;
  payload: unknown;
  createdAt: string | Date;
};

type JsonObject = Record<string, unknown>;

// The thread a transcript is built for, where an event reads differently in
// its own thread: a request to finish addressed to the thread itself is
// said in the words of their one owner (describeFinishRequest,
// src/capabilities/thread-verbs.ts) — handed in, this file imports nothing.
export type TranscriptReader = {
  threadId: string;
  finishRequest: (event: { actor: string; payload: JsonObject }) => string;
};

// Fields of one specific event type; null — the event stays out of the
// transcript.
type Renderer = (payload: JsonObject, event: TranscriptEvent, reader: TranscriptReader | undefined) => JsonObject | null;

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

function isoDate(value: string | Date): string {
  return typeof value === 'string' ? value : value.toISOString();
}

// Drops null/undefined fields so that optional values do not add noise to
// the transcript.
function omitNullish(fields: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined));
}

// A token count as a person reads it: "850", "308k".
function readableTokens(tokens: number): string {
  return tokens < 1000 ? String(Math.round(tokens)) : `${Math.round(tokens / 1000)}k`;
}

// The `session` of a thread.completed as one line: the context window the
// session ended with and how many times it compacted itself —
// "context 308k/700k (44%), auto-compactions: 2". The window is left out
// when it was never measured; null when the payload carries no session.
function completedSessionLine(value: unknown): string | null {
  const { context, autoCompactions } = asObject(value);

  if (typeof autoCompactions !== 'number') {
    return null;
  }

  const { used, max } = asObject(context);
  const parts: string[] = [];

  if (typeof used === 'number' && typeof max === 'number' && max > 0) {
    parts.push(`context ${readableTokens(used)}/${readableTokens(max)} (${Math.round((used / max) * 100)}%)`);
  }

  parts.push(`auto-compactions: ${autoCompactions}`);

  return parts.join(', ');
}

// Truncation of long events: the JSON stays valid — the value is walked
// deeply and only string fields longer than the limit are cut, other types
// are untouched. An event with at least one cut string gets the flag
// truncated: true; the full content stays in the log behind get_event(seq).
const STRING_LIMIT_MAX = 8000;
const STRING_LIMIT_MIN = 200;
const STRING_LIMIT_DECAY = 0.97;

function stringLimitForPosition(distanceFromEnd: number): number {
  return Math.max(STRING_LIMIT_MIN, Math.round(STRING_LIMIT_MAX * STRING_LIMIT_DECAY ** distanceFromEnd));
}

const TRUNCATED_FLAG = 'truncated';

type TruncateResult = {
  value: unknown;
  truncated: boolean;
};

function truncateLongStrings(value: unknown, limit: number): TruncateResult {
  if (typeof value === 'string') {
    if (value.length <= limit) {
      return { value, truncated: false };
    }

    return { value: `${value.slice(0, limit)}…`, truncated: true };
  }

  if (Array.isArray(value)) {
    let truncated = false;
    const items = value.map(item => {
      const result = truncateLongStrings(item, limit);

      truncated ||= result.truncated;

      return result.value;
    });

    return { value: items, truncated };
  }

  if (value && typeof value === 'object') {
    let truncated = false;
    const entries = Object.entries(value).map(([key, item]) => {
      const result = truncateLongStrings(item, limit);

      truncated ||= result.truncated;

      return [key, result.value];
    });

    return { value: Object.fromEntries(entries), truncated };
  }

  return { value, truncated: false };
}

// "Who speaks" for user messages: a compact display name from the identity
// payload — group transcripts are multi-voice (§6). The user's own name
// (displayName — one person, one voice whatever the channel) with the
// channel's username.
function renderIdentity(identity: unknown): string | null {
  const object = asObject(identity);
  const name = typeof object.displayName === 'string' ? object.displayName.trim() : '';
  const username = typeof object.username === 'string' && object.username ? `@${object.username}` : null;

  if (name && username) {
    return `${name} (${username})`;
  }

  return name || username;
}

// agent.message content blocks (§9 canon — a different subject from tool
// results) rendered compactly: text inline, binary refs by fileId.
function renderContentBlocks(content: unknown): { text: string | null; files: unknown[] } {
  const blocks = Array.isArray(content) ? content : [];
  const textParts: string[] = [];
  const files: unknown[] = [];

  for (const block of blocks) {
    const object = asObject(block);

    if (object.type === 'text' && typeof object.text === 'string') {
      textParts.push(object.text);
    } else if (object.type === 'image' || object.type === 'file') {
      files.push(omitNullish({ type: object.type, fileId: object.fileId }));
    } else if (object.type === 'resource_link') {
      files.push(omitNullish({ type: object.type, name: object.name, mimeType: object.mimeType, size: object.size }));
    }
  }

  return { text: textParts.length ? textParts.join('\n') : null, files };
}

// The general FileRef.url rule of this projection: a presigned url expires
// within minutes, so wherever a FileRef appears in a tool result it is
// rendered without its url in historical MCP results. A FileRef
// is detected structurally: id + originalFilename + contentType + url.
function stripFileRefUrls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => stripFileRefUrls(item));
  }

  if (!value || typeof value !== 'object') {
    return value;
  }

  const object = value as JsonObject;
  const isFileRef =
    typeof object.id === 'string' &&
    typeof object.url === 'string' &&
    'originalFilename' in object &&
    'contentType' in object;

  const entries = Object.entries(object)
    .filter(([key]) => !(isFileRef && key === 'url'))
    .map(([key, item]) => [key, stripFileRefUrls(item)]);

  return Object.fromEntries(entries);
}

// Raw MCP content blocks of a structuredContent-less result, compacted for
// the transcript: text inline, binary payloads as markers without the bytes
// (the full event stays in the log behind get_event(seq)). The renderer
// knows ONLY the raw MCP form — canonical fileId blocks of old history are
// not supported and degrade to bare markers.
function renderRawContentBlocks(content: unknown): { text: string | null; blocks: unknown[] } {
  const items = Array.isArray(content) ? content : [];
  const textParts: string[] = [];
  const blocks: unknown[] = [];

  for (const item of items) {
    const object = asObject(item);

    if (object.type === 'text' && typeof object.text === 'string') {
      textParts.push(object.text);
    } else if (object.type === 'image' || object.type === 'audio') {
      blocks.push(
        omitNullish({
          type: object.type,
          mimeType: object.mimeType,
          ...(typeof object.data === 'string' ? { base64Length: object.data.length } : {}),
        }),
      );
    } else if (object.type === 'resource_link') {
      blocks.push(
        omitNullish({ type: object.type, uri: object.uri, name: object.name, mimeType: object.mimeType, size: object.size }),
      );
    } else if (object.type === 'resource') {
      const resource = asObject(object.resource);

      if (typeof resource.text === 'string') {
        textParts.push(resource.text);
      } else {
        blocks.push(
          omitNullish({
            type: object.type,
            uri: resource.uri,
            mimeType: resource.mimeType,
            ...(typeof resource.blob === 'string' ? { base64Length: resource.blob.length } : {}),
          }),
        );
      }
    } else {
      blocks.push(omitNullish({ type: object.type ?? 'unknown' }));
    }
  }

  return { text: textParts.length ? textParts.join('\n') : null, blocks };
}

const renderers: Record<string, Renderer> = {
  // payload: { text, blocks?, files?, filesNotReceived?, identity }. The
  // identity is collapsed into a display name; file metadata rides along
  // for the model, and so do the files the channel could not take in.
  'user.message': payload =>
    omitNullish({
      from: renderIdentity(payload.identity),
      text: typeof payload.text === 'string' && payload.text ? payload.text : undefined,
      files: Array.isArray(payload.files) && payload.files.length ? payload.files : undefined,
      filesNotReceived: Array.isArray(payload.filesNotReceived) && payload.filesNotReceived.length ? payload.filesNotReceived : undefined,
    }),

  // payload: { content: ContentBlock[] } — the agent's own outgoing message.
  'agent.message': payload => {
    const { text, files } = renderContentBlocks(payload.content);

    return omitNullish({
      text,
      files: files.length ? files : undefined,
    });
  },

  // Tool calls: started/completed/failed are not correlated with each other.
  // callId is internal correlation and is not rendered.
  // The text of a charter stays out of the transcript — the one in force
  // stands in the instructions: the call that writes it shows its length.
  'tool.call.started': payload => {
    const { functionName, input } = payload;
    const text = functionName === 'set_charter' ? asObject(input).text : undefined;

    return { functionName, input: typeof text === 'string' ? { chars: text.length } : input };
  },

  // payload: { callId, functionName, serverName?, toolName?, result }. The
  // strict reading rule (§9): structuredContent is primary — when present
  // the content blocks are not read at all; without it the raw MCP blocks
  // are compacted. FileRef urls are stripped by the general projection rule.
  'tool.call.completed': payload => {
    if ('value' in payload) {
      const { value, functionName } = payload;
      if (functionName === 'describe' && asObject(value).kind === 'capability') {
        const { name, accounts } = asObject(value);
        return omitNullish({ functionName, described: name, accounts });
      }
      // Large arrays of short items would evade the per-string limit.
      const json = JSON.stringify(value);
      if (json.length > STRING_LIMIT_MAX) return { functionName, preview: json.slice(0, STRING_LIMIT_MAX), truncated: true };
      return { functionName, value };
    }

    const result = asObject(payload.result);
    const isError = result.isError === true ? true : undefined;

    if (result.structuredContent !== undefined) {
      return omitNullish({
        functionName: payload.functionName,
        isError,
        structured: stripFileRefUrls(result.structuredContent),
      });
    }

    const { text, blocks } = renderRawContentBlocks(result.content);

    return omitNullish({
      functionName: payload.functionName,
      isError,
      text,
      blocks: blocks.length ? blocks : undefined,
    });
  },

  'tool.call.failed': payload => ({
    functionName: payload.functionName,
    error: payload.error,
  }),

  // Thread lifecycle (§5.1) as seen from a parent's transcript: the child's
  // threadId comes from the envelope — the model needs it for cancel_thread
  // and threads_get. Inputs and summaries stay whole; the decay/truncation
  // machinery bounds them like everything else.
  'thread.started': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      agent: payload.agent,
      title: payload.title,
      input: payload.input,
      files: Array.isArray(payload.files) && payload.files.length ? payload.files : undefined,
    }),

  'thread.progress': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      text: payload.text,
    }),

  // Addressed inter-thread message: for an outgoing message targetThreadId
  // names the child, for an incoming one threadId names the author. fileIds
  // are the message's file references — usable wherever fileIds are accepted.
  'thread.message': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      targetThreadId: event.targetThreadId,
      text: payload.text,
      fileIds: Array.isArray(payload.fileIds) && payload.fileIds.length ? payload.fileIds : undefined,
      redirectedFromThreadId: payload.redirectedFromThreadId,
    }),

  // session — what the child's session came to, in one line (a Claude
  // thread's terminal carries it; absent otherwise).
  'thread.completed': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      summary: payload.summary,
      session: completedSessionLine(payload.session),
    }),

  'thread.failed': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      error: payload.error,
      redirectedFromThreadId: payload.redirectedFromThreadId,
    }),

  'thread.cancelled': (payload, event) =>
    omitNullish({
      threadId: event.threadId,
      reason: payload.reason,
      requestedBy: payload.requestedBy,
    }),

  'thread.cancel': (payload, event) =>
    omitNullish({
      targetThreadId: event.targetThreadId,
      reason: payload.reason,
    }),

  // The reader's own one-hop commands (finish_thread, and the user's from a
  // surface): which child, and what was asked — so the model sees that the
  // request is already out and waits for the child's completion instead of
  // asking again. Addressed to the reader's own thread it is the request to
  // wrap up, in the words every agent gets it in.
  'thread.finish': (payload, event, reader) =>
    reader && event.targetThreadId === reader.threadId
      ? omitNullish({
          request: reader.finishRequest({ actor: event.actor, payload }),
          reason: payload.reason,
        })
      : omitNullish({
          targetThreadId: event.targetThreadId,
          reason: payload.reason,
        }),

  'thread.pause': (_payload, event) =>
    omitNullish({
      targetThreadId: event.targetThreadId,
    }),

  'thread.decide': (payload, event) =>
    omitNullish({
      targetThreadId: event.targetThreadId,
      askId: payload.askId,
      decision: payload.decision,
    }),

  // A write of the thread's charter: the mark of the moment and the length
  // of the text, never the text — the charter in force stands whole in the
  // instructions, and this version reads by its seq.
  'thread.charter': payload => ({
    chars: typeof payload.text === 'string' ? payload.text.length : 0,
    note: 'the charter was written here; the one in force stands in your instructions',
  }),

  'thread.notification': payload => ({
    level: payload.level,
    text: payload.text,
  }),

  // A question of a (remote) agent that needs the user's decision, and its
  // resolution. askId is the key of a decision; the model relays, never
  // decides (no tool of ours decides).
  'agent.ask': payload =>
    omitNullish({
      askId: payload.askId,
      kind: payload.kind,
      text: payload.text,
      options: Array.isArray(payload.options) && payload.options.length ? payload.options : undefined,
      link: typeof payload.link === 'string' ? payload.link : undefined,
      note: 'needs the user’s decision — relay it; the user decides in the console or by the link',
    }),
  'agent.ask.resolved': payload => ({
    askId: payload.askId,
    outcome: payload.outcome,
  }),

  'system.exception': payload =>
    omitNullish({
      error: payload.error,
      eventType: payload.eventType,
      consumerName: payload.consumerName,
    }),

  // Restart lifecycle: the request in the requester's transcript, the
  // completion delivered by the fresh process (redirected to main when the
  // requester thread already finished).
  'system.restart.requested': payload =>
    omitNullish({
      reason: payload.reason,
      requestedBy: payload.requestedBy,
    }),

  // A scheduled task firing (schedule heart → main thread): slug names the
  // registered task, note is a note-task's data; a program task carries the
  // id of its run and the value it returned, and a body of the former kind
  // 'code' may push fields of its own — they ride along after the known
  // ones. `wake` is the router's: it says whether the event started a turn.
  'schedule.fired': payload => {
    const { slug, name, note, wake: _wake, ...rest } = payload;

    return omitNullish({ slug, name, note, ...rest });
  },

  // Every boot tells a thread run on turns that the app restarted: the event
  // is the thread's wake, the status block says what goes on now.
  'system.restarted': payload =>
    omitNullish({
      note: 'the Balabash app restarted; this thread goes on',
      rolledBack: payload.rolledBack,
      rollbackReason: payload.rollbackReason,
      migrationsFailed: payload.migrationsFailed,
    }),

  'system.restart.completed': payload =>
    omitNullish({
      requestSeq: payload.requestSeq,
      reason: payload.reason,
      rolledBack: payload.rolledBack,
      rollbackReason: payload.rollbackReason,
      migrationsFailed: payload.migrationsFailed,
      redirectedFromThreadId: payload.redirectedFromThreadId,
    }),
};

type RenderedEvent = {
  at: string;
  envelope: JsonObject;
  fields: JsonObject;
};

// Builds the envelope and the event fields without truncation; null — the
// event stays out of the transcript. Truncation is applied separately, once
// the event's position among the included ones is known.
function renderEvent(event: TranscriptEvent, { self, reader }: TranscriptOptions): RenderedEvent | null {
  const renderer = renderers[event.type];
  const envelope: JsonObject = {
    seq: Number(event.seq),
    type: event.type,
    // The reader's own actions are ambient. A task acts independently in
    // the same thread; keep its identity even on a condensed message or birth.
    ...(event.task ? { actor: 'task', task: event.task } : {}),
    ...(event.actor === 'agent' && event.agentName && event.agentName !== self
      ? { agent: event.agentName }
      : {}),
  };

  let fields: JsonObject | null;

  if (renderer) {
    fields = renderer(asObject(event.payload), event, reader);
  } else {
    // A type without a renderer (thread lifecycle of future children, domain
    // events of dynamic agents): the whole payload spills into the envelope.
    // seq/type/at/agent and truncated are ours; a same-named payload field is
    // not lost — it moves under the payload_ prefix.
    const payload = asObject(event.payload);

    fields = Object.fromEntries(
      Object.entries(payload).map(([key, value]) => [
        key in envelope || key === TRUNCATED_FLAG || key === 'at' ? `payload_${key}` : key,
        value,
      ]),
    );
  }

  if (!fields) {
    return null;
  }

  return { at: isoDate(event.createdAt), envelope, fields };
}

function finalizeEvent({ envelope, fields }: RenderedEvent, stringLimit: number): JsonObject {
  const { value: truncatedFields, truncated } = truncateLongStrings(fields, stringLimit);

  return {
    ...envelope,
    ...(truncated ? { [TRUNCATED_FLAG]: true } : {}),
    ...(truncatedFields as JsonObject),
  };
}

// The total transcript budget in chars. Accumulated from the newest events
// back into history: an event that does not fit whole is dropped along with
// everything older than it.
const TRANSCRIPT_CHAR_LIMIT = 50_000;

// This many newest events always make the transcript, even when the budget
// is already exceeded: the model must not be left without its immediate
// context. String field truncation applies to them like to everything else.
const ALWAYS_INCLUDED_EVENTS = 10;

// Exact timestamps on every event mostly repeat the same moment and consume a
// meaningful part of the transcript. One marker anchors the first included
// event; another is inserted only when the visible timeline advances by at
// least this much.
const TIME_MARKER_GAP_MS = 30 * 60 * 1000;

type TranscriptLine = {
  at: string;
  event: string;
};

function timeMarker(at: string): string {
  return JSON.stringify({ type: 'system.time', at });
}

function hasTimeGap(previous: TranscriptLine, current: TranscriptLine): boolean {
  const previousMs = new Date(previous.at).getTime();
  const currentMs = new Date(current.at).getTime();

  return Number.isFinite(previousMs) && Number.isFinite(currentMs) && currentMs - previousMs >= TIME_MARKER_GAP_MS;
}

function renderLines(lines: TranscriptLine[]): string {
  const output: string[] = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;

    if (index === 0 || hasTimeGap(lines[index - 1]!, line)) {
      output.push(timeMarker(line.at));
    }

    output.push(line.event);
  }

  return output.join('\n');
}

export type Transcript = {
  text: string;
  // True when the char budget dropped the oldest events: the text does not
  // cover the whole input slice. Renderer omissions (null renders) are by
  // design and do not raise the flag.
  dropped: boolean;
};

export type TranscriptOptions = {
  // Overrides TRANSCRIPT_CHAR_LIMIT (the budget of the agent the transcript
  // is built for).
  charLimit?: number;
  // The agent the transcript is built for: its own events carry no `agent`
  // field, everyone else's name their author. Without one every agent's
  // event names its author.
  self?: string;
  // The thread the transcript is built for; without one every event reads
  // as it does from outside its thread.
  reader?: TranscriptReader;
};

export function buildTranscript(events: TranscriptEvent[], options: TranscriptOptions = {}): Transcript {
  const charLimit = options.charLimit ?? TRANSCRIPT_CHAR_LIMIT;
  const rendered = events.map(event => renderEvent(event, options)).filter(item => item !== null);

  const lines = rendered.map((item, index) => ({
    at: item.at,
    event: JSON.stringify(finalizeEvent(item, stringLimitForPosition(rendered.length - 1 - index))),
  }));

  let included: TranscriptLine[] = [];

  for (let index = lines.length - 1; index >= 0; index--) {
    const mandatory = included.length < ALWAYS_INCLUDED_EVENTS;
    const candidate = [lines[index]!, ...included];

    if (!mandatory && renderLines(candidate).length > charLimit) {
      break;
    }

    included = candidate;
  }

  return {
    text: renderLines(included),
    dropped: included.length < lines.length,
  };
}
