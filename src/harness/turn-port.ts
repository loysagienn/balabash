// The port of an agent that runs on turns (turn-run.ts): the head of its
// requests — the role's instructions with the turn contract of the
// configured backend and the catalog's own instructions, the tools of the
// agent's grant, and the charter of the thread when the agent holds one —
// and the dispatcher of the calls the model makes. The same
// port serves a live turn, a prewarm ping and the showcase
// (scripts/render-context.ts): the head must agree byte for byte among them.

import { readCharter, type Charter } from '../core/charter.ts';
import type { AgentPassport, TurnAgentSpec } from '../core/contract.ts';
import { createCatalogPort } from './catalog-port.ts';
import { getLlmBackend } from './openai/backend.ts';
import type { CatalogOpeningContext, FunctionCall, FunctionDefinition } from './turn-contract.ts';

// The turn contract paragraph differs by backend driver (turn-driver.ts):
// over the Responses API the model is forced to call functions and ends the
// turn with do_nothing; over the Messages API the model may answer in text —
// delivered to the user as its message — and the turn ends when it stops
// calling tools. A role's instructions take the paragraph of the configured
// backend and place it among their own.
const TURN_CONTRACTS = {
  'function-calls':
    'Use function calls for every response. Send user-facing text in the user’s language through send_message. After each result, continue with any calls the newest events require. Call do_nothing when you have handled them, including when they require no action.',
  'text-and-tools':
    'Use tool calls until you have handled the newest events. Any plain text you write is sent to the user immediately, including text alongside tool calls. Reply in the user’s language. Use send_message only to send files. The turn ends when you answer without tool calls. If nothing needs saying, end without text.',
} as const;

const COMPATIBLE_RULE = 'For example, to say "Hello", call send_message with {"text":"Hello"}. To end the turn, call do_nothing with {}.';

// The Responses API ends its turn with this protocol function.
const END_TURN_FUNCTION: FunctionDefinition = {
  type: 'function',
  name: 'do_nothing',
  description:
    'End your turn: nothing more to do for the newest events. Call it as the last call, once every other ' +
    'call of this turn has returned — or right away when the newest events need no action at all.',
  strict: true,
  parameters: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

// The charter of the thread as it closes the instructions of an agent that
// holds one (`turns.charter`): the text in force, whole, with the event that
// wrote it — or the word that there is none yet. Part of the prompt-cache
// head: a write of the charter changes the head once, and the turns after it
// extend each other again.
export function charterBlock(charter: Pick<Charter, 'text' | 'seq'> | null): string {
  return charter
    ? `The charter of this thread, as event ${charter.seq} wrote it:\n\n<charter>\n${charter.text}\n</charter>`
    : 'The charter of this thread: none is written yet.';
}

// What the port needs of the agent: the passport its grant is computed for,
// the role's instructions around the turn contract paragraph, and whether
// the thread holds a charter.
export type TurnPortAgent = {
  passport: AgentPassport;
  turns: Pick<TurnAgentSpec, 'instructions' | 'charter'>;
};

export async function createTurnPort(agent: TurnPortAgent, workspaceId: string, threadId: string) {
  const backend = getLlmBackend().kind;
  const instructions = agent.turns.instructions(TURN_CONTRACTS[backend === 'anthropic' ? 'text-and-tools' : 'function-calls']) +
    (backend === 'openai-compatible' ? '\n\n' + COMPATIBLE_RULE : '');
  const port = await createCatalogPort(agent.passport, workspaceId, threadId, backend === 'openai-compatible' ? 'root-functions' : 'function');
  // Read here, where the turn and the ping both get their head: the two
  // agree on the charter as on everything else.
  const charter = agent.turns.charter ? '\n\n' + charterBlock(await readCharter(threadId)) : '';
  const head = { instructions: instructions + '\n\n' + port.instructions + charter, tools: port.tools };
  if (backend === 'anthropic') {
    return {
      head: { ...head, deferredTools: port.capabilityDefinitions() },
      grantKey: port.grantKey,
      sampleOpenings: port.sampleOpenings,
      dispatch: port.dispatch,
    };
  }
  return {
    head: { ...head, tools: [...port.tools, END_TURN_FUNCTION] },
    sampleOpenings: port.sampleOpenings,
    grantKey: port.grantKey,
    dispatch: (call: FunctionCall, openings: CatalogOpeningContext, signal?: AbortSignal) =>
      call.name === END_TURN_FUNCTION.name
        ? { kind: 'end' as const }
        : port.dispatch(call, openings, signal),
  };
}
