// The inner loop of one model turn over the OpenAI Responses API (§8.1):
// Every catalog result goes back to the model as a function_call_output.
// do_nothing ends the turn after dispatching every call in that response.
//
// How one iteration continues into the next is the backend's business
// (backend.ts): with stateful turns the next request carries
// previous_response_id and only the outputs; without them it carries the
// whole input so far plus the response's own output items (function_call,
// reasoning, message — a reasoning model needs its reasoning echoed back)
// plus the outputs. Stateless requests carry newly opened definitions in
// tools, while OpenAI accepts additional_tools in the input stream. What
// arrived in the thread meanwhile (`arrivals`) follows the outputs as a user
// message — the role the transcript chunks have.
//
// Also home of the prompt-cache prewarm ping (prewarmPrompt, explicit
// prompt cache only): the same request shape with
// prompt_cache_options.prewarm, which refreshes the cached prefix without
// generating output. The two share one request builder on purpose — any
// parameter that differs between them would be a different cache entry.

import { APIError } from 'openai';
import type {
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseInput,
  ResponseInputItem,
} from 'openai/resources/responses/responses';
import { TurnCut } from '../turn-contract.ts';
import type { DispatchResult, FunctionCall, PrewarmPrompt, RequestHead, TurnArrivals, TurnLimits, TurnOutcome, TurnPrompt } from '../turn-contract.ts';
import { getLlmBackend } from './backend.ts';
import type { LlmBackend } from './backend.ts';
import { getOpenaiClient } from './client.ts';
import type { startLlmRequestMetrics } from './llm-metrics.ts';

// The contract types, re-exported for the readers that knew them here.
export type { DispatchResult, FunctionCall, FunctionDefinition, TurnOutcome } from '../turn-contract.ts';

// Whether a turn failed because the backend could not serve the model: no
// connection or no answer in time (the SDK's errors without a status), a
// server error, the model unknown to the server, or throttled. A request
// the server refuses as malformed (400) and a turn the model itself did not
// end are not: another model would get the same request.
export function isModelUnavailable(error: unknown): boolean {
  if (!(error instanceof APIError)) {
    return false;
  }

  const { status } = error;

  return status === undefined || status >= 500 || status === 404 || status === 408 || status === 429;
}

// The prompt in Responses API shape: each frozen chunk a user message, the
// volatile status a developer message after them. A prewarm prompt has no
// status: the request ends with the frozen prefix.
function toInput({ chunks, openings = [], statusText }: PrewarmPrompt & { statusText?: string }): ResponseInput {
  return [
    ...chunks.flatMap((text, index): ResponseInputItem[] => [
      { role: 'user', content: [{ type: 'input_text', text }] },
      ...openings.filter(opening => opening.afterChunk === index + 1).flatMap((opening): ResponseInputItem[] => [
        { role: 'user', content: [{ type: 'input_text', text: `Opened: ${opening.definition.name}\n${opening.text}` }] },
        { type: 'additional_tools', role: 'developer', tools: [opening.definition] },
      ]),
    ]),
    ...(statusText === undefined
      ? []
      : [
          {
            role: 'developer' as const,
            content: [{ type: 'input_text' as const, text: statusText }],
          },
        ]),
  ];
}

// The request parameters shared by every call of a thread: the prompt-cache
// prefix depends on them (model, instructions, tools), so turns and prewarm
// pings must agree byte for byte. The head's effort is not sent: the
// Responses API request carries no reasoning setting.
function baseRequest({ model, instructions, tools }: Pick<RequestHead, 'model' | 'instructions' | 'tools'>, input: ResponseInput): ResponseCreateParamsNonStreaming {
  return {
    model,
    instructions,
    input,
    tools,
    tool_choice: 'required',
    parallel_tool_calls: true,
  };
}

type RunTurnOptions = Omit<RequestHead, 'effort'> & {
  // The response length is the server's: only the number of requests is bounded.
  limits: Pick<TurnLimits, 'maxIterations'>;
  prompt: TurnPrompt;
  metrics: ReturnType<typeof startLlmRequestMetrics>;
  dispatch: (call: FunctionCall) => Promise<DispatchResult>;
  // What arrived in the thread meanwhile, asked before every request that
  // follows the calls of a response (TurnArrivals).
  arrivals?: () => Promise<TurnArrivals | null>;
  // Response id of the thread's previous request with this prefix; when set,
  // the first request asks the server for prompt-cache diagnostics against
  // it (free; recorded by the metrics).
  cacheComparisonResponseId?: string | null;
  // Raised to cut the turn (TurnCut).
  signal?: AbortSignal;
  // Test seam: the client and the backend description, the real ones by
  // default.
  deps?: {
    client?: TurnClient;
    backend?: LlmBackend;
  };
};

// What the loop needs of the OpenAI client — the SDK client satisfies it,
// a scripted fake in tests too.
export type TurnClient = {
  responses: { create(params: ResponseCreateParamsNonStreaming): Promise<Response> };
};

// The next iteration's request continuation: the two ways a turn carries its
// own history, see the header.
type Continuation = { input: ResponseInput; previousResponseId?: string };

function continueStateful(response: Response, outputs: ResponseInputItem[]): Continuation {
  return { input: outputs, previousResponseId: response.id };
}

function continueStateless(input: ResponseInput, response: Response, outputs: ResponseInputItem[]): Continuation {
  const history = typeof input === 'string' ? [{ role: 'user' as const, content: input }] : input;

  return { input: [...history, ...(response.output as ResponseInputItem[]), ...outputs] };
}

export async function runTurn({
  model,
  instructions,
  tools,
  limits,
  prompt,
  metrics,
  dispatch,
  arrivals,
  cacheComparisonResponseId,
  signal,
  deps,
}: RunTurnOptions): Promise<TurnOutcome> {
  const client: TurnClient = deps?.client ?? getOpenaiClient();
  const backend = deps?.backend ?? getLlmBackend();
  const explicitCache = backend.promptCache === 'explicit';

  let input: ResponseInput = toInput(prompt);
  let previousResponseId: string | undefined;
  let firstResponseId: string | undefined;
  // What the request about to go out carries of the thread's arrivals.
  let arrived: TurnArrivals | null = null;

  for (let iteration = 1; ; iteration += 1) {
    if (signal?.aborted) {
      throw new TurnCut();
    }

    if (iteration > limits.maxIterations) {
      throw new Error(`turn did not end within ${limits.maxIterations} iterations (the model never called do_nothing)`);
    }

    const response = await metrics.measure(() =>
      client.responses.create({
        ...baseRequest({ model, instructions, tools }, input),
        ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
        ...(explicitCache ? { prompt_cache_key: prompt.cacheKey } : {}),
        ...(explicitCache && !firstResponseId && cacheComparisonResponseId
          ? { prompt_cache_options: { comparison_response_id: cacheComparisonResponseId } }
          : {}),
      }),
    );

    firstResponseId ??= response.id;

    // Cut while the model was answering: the answer is dropped whole.
    if (signal?.aborted) {
      throw new TurnCut();
    }

    const functionCalls = response.output.filter(item => item.type === 'function_call');

    if (!functionCalls.length) {
      throw new Error(`OpenAI response ${response.id} contains no function calls`);
    }

    // The model answered the request that carried the arrivals.
    arrived?.delivered();
    arrived = null;

    const outputs: ResponseInputItem[] = [];
    let ended = false;

    for (const functionCall of functionCalls) {
      if (signal?.aborted) {
        throw new TurnCut();
      }

      const outcome = await dispatch({
        callId: functionCall.call_id,
        name: functionCall.name,
        arguments: functionCall.arguments,
      });

      switch (outcome.kind) {
        case 'catalog':
          outputs.push({
            type: 'function_call_output', call_id: functionCall.call_id,
            output: outcome.attachment ? [
              { type: 'input_text', text: outcome.text },
              outcome.attachment.kind === 'image'
                ? { type: 'input_image', image_url: outcome.attachment.url, detail: 'auto' }
                : { type: 'input_file', file_url: outcome.attachment.url },
            ] : outcome.text,
          });
          if (outcome.definition) {
            if (!backend.statefulTurns) {
              // This turn only. Preserve the initial head and earlier requests.
              tools = [...tools, outcome.definition];
            } else {
              outputs.push({ type: 'additional_tools', role: 'developer', tools: [outcome.definition] });
            }
          }
          break;

        case 'end':
          ended = true;
          break;
      }
    }

    if (ended) {
      return { firstResponseId };
    }

    arrived = (await arrivals?.()) ?? null;

    if (arrived) {
      outputs.push({ role: 'user', content: [{ type: 'input_text', text: arrived.text }] });
    }

    const next = backend.statefulTurns
      ? continueStateful(response, outputs)
      : continueStateless(input, response, outputs);

    input = next.input;
    previousResponseId = next.previousResponseId;
  }
}

type PrewarmOptions = Omit<RequestHead, 'effort'> & {
  prompt: PrewarmPrompt;
  client?: TurnClient;
  metrics: ReturnType<typeof startLlmRequestMetrics>;
  cacheComparisonResponseId?: string | null;
};

/**
 * Refreshes the prompt-cache prefix of a thread: the same request as a
 * turn's first one without the status tail (no part of the prefix), with
 * prompt_cache_options.prewarm — the server reuses
 * (or writes) the prefix and generates nothing. On a warm prefix this is a
 * pure cached read; on a cold one it writes the prefix at the write rate,
 * which the next real turn then finds warm. Returns the response id.
 */
export async function prewarmPrompt({
  model,
  instructions,
  tools,
  prompt,
  metrics,
  cacheComparisonResponseId,
  client: scriptedClient,
}: PrewarmOptions): Promise<string> {
  if (getLlmBackend().promptCache !== 'explicit') {
    throw new Error('prewarmPrompt requires a backend with an explicit prompt cache');
  }

  const client = scriptedClient ?? getOpenaiClient();
  const response = await metrics.measure(() =>
    client.responses.create({
      ...baseRequest({ model, instructions, tools }, toInput(prompt)),
      prompt_cache_key: prompt.cacheKey,
      prompt_cache_options: {
        prewarm: true,
        ...(cacheComparisonResponseId ? { comparison_response_id: cacheComparisonResponseId } : {}),
      },
    }),
  );

  return response.id;
}
