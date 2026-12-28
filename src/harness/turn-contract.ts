// The provider-neutral contract of one model turn (§8.1): what the run of
// turns (turn-run.ts) hands a backend driver and what comes back. Two
// drivers implement it — src/harness/openai/turn.ts (the Responses API, for
// the 'openai' and 'openai-compatible' backends) and
// src/harness/anthropic/turn.ts (the Messages API); turn-driver.ts picks one
// by the configured backend. Nothing here names a provider's wire shapes.

import type { EffortLevel } from '../core/contract.ts';

// A tool the model may call: the one definition shape of the turn port
// (turn-port.ts), serialized per driver. Catalog functions allow omitted optional
// fields and validate them when called.
export type FunctionDefinition = {
  type: 'function';
  name: string;
  description: string;
  strict: boolean;
  parameters: Record<string, unknown>;
};

// The catalog entries introduced under the current prompt prefix.
export type CatalogOpeningContext = {
  seenNodes: Set<string>;
  introduce(callId: string, definition: FunctionDefinition, text: string): boolean;
};

// One call the model made, arguments as the JSON text the dispatcher parses.
export type FunctionCall = {
  callId: string;
  name: string;
  arguments: string;
};

export type CatalogResult = {
  kind: 'catalog';
  text: string;
  isError?: true;
  definition?: FunctionDefinition;
  attachment?: { kind: 'image' | 'pdf'; url: string };
};

export type DispatchResult =
  | CatalogResult
  // The model declares the turn over: nothing more to do for the newest
  // events. The other calls of the same response are still dispatched.
  | { kind: 'end' };

// The prompt of a turn's first request, as the prompt builder assembles it
// (src/harness/openai/prompt-builder.ts): the frozen transcript chunks —
// byte-identical across turns while the cache prefix lives — and the
// volatile status tail rendered fresh every turn. Each driver renders the
// two into its provider's message shapes.
export type TurnPrompt = {
  chunks: string[];
  // Definitions introduced after each frozen transcript chunk, in opening order.
  openings?: { afterChunk: number; callId: string; definition: FunctionDefinition; text: string }[];
  statusText: string;
  // Stable per thread: routes requests to the machine holding the cache
  // where the provider supports such routing (OpenAI's prompt_cache_key).
  cacheKey: string;
};

// The prompt of a prewarm ping: the frozen chunks alone. The status rides
// after the last cache breakpoint and is no part of the prefix a ping
// refreshes — sending it would only be paid for at the uncached rate.
export type PrewarmPrompt = Pick<TurnPrompt, 'chunks' | 'cacheKey' | 'openings'>;

// The request parameters shared by every call of a thread: the prompt-cache
// prefix depends on them (model, instructions, tools, effort), so turns and
// prewarm pings must agree byte for byte.
export type RequestHead = {
  model: string;
  instructions: string;
  tools: FunctionDefinition[];
  // Declared in the request but loaded into context only by a reference.
  deferredTools?: FunctionDefinition[];
  // Reasoning effort of the agent's turns, where the backend takes one (the
  // Anthropic driver's output_config.effort).
  effort: EffortLevel;
};

// The telemetry context of a turn's requests (llm_requests rows).
export type LlmRequestContext = {
  workspaceId: string;
  threadId: string;
  lastSeq: bigint;
  requestedModel: string;
  // 'turn' — a model turn (1..N requests); 'keepalive' — a prompt-cache
  // prewarm ping (one request, no output).
  purpose: 'turn' | 'keepalive';
};

// What arrived in the thread while a turn runs, as the run hands it to the
// driver. The driver asks for it once the calls of a response are
// dispatched and another request follows: the text rides to the model with
// the results of those calls, and `delivered` is called when the request
// that carried it has been answered with a response the turn goes on with —
// a request that failed, or whose answer was dropped, delivered nothing.
export type TurnArrivals = {
  text: string;
  delivered: () => void;
};

// A turn cut from outside — the Stop of a surface, the end of its thread:
// what a driver throws when the signal of the turn is raised. It checks the
// signal before every request to the model, when the answer is in and
// before every call it would dispatch: a request in flight and a call in
// flight run to their end and nothing follows them — an answer that came
// to a cut turn is dropped whole, its text unsaid. A program is many calls
// in one: the run hands the signal to it, and it stops where it is
// (src/tree/call-journal.ts). Not a failure: the run journals none.
export class TurnCut extends Error {
  constructor() {
    super('the turn was cut');
  }
}

export type TurnOutcome = {
  // Id of the turn's first response — the next baseline for cache
  // diagnostics where the provider offers them.
  firstResponseId: string;
};

// The bounds of one turn, set by the agent the turn belongs to. A turn that
// never ends is a model looping on itself (sending message after message,
// re-spawning): past maxIterations requests it is a failure. maxOutputTokens
// is the room for the thinking and the tool calls of one response, where the
// backend takes a limit (Anthropic's max_tokens); a response cut there is a
// failure too (its tool inputs may be truncated), not a retry point. The run
// journals a thrown turn as system.exception.
export type TurnLimits = {
  maxIterations: number;
  maxOutputTokens: number;
};
