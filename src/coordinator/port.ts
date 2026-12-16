import { coordinator } from '../../agents/access.ts';
import { getLlmBackend } from '../harness/openai/backend.ts';
import type { CatalogOpeningContext, FunctionCall } from '../harness/turn-contract.ts';
import { createCatalogPort } from '../harness/catalog-port.ts';
import { buildCoordinatorInstructions, END_TURN_FUNCTION, turnContractOf } from './instructions.ts';

const COMPATIBLE_RULE = 'For example, to say "Hello", call send_message with {"text":"Hello"}. To end the turn, call do_nothing with {}.';

export async function coordinatorPort(workspaceId: string, threadId: string) {
  const backend = getLlmBackend().kind;
  const instructions = buildCoordinatorInstructions(turnContractOf(backend)) +
    (backend === 'openai-compatible' ? '\n\n' + COMPATIBLE_RULE : '');
  const port = await createCatalogPort(coordinator, workspaceId, threadId, backend === 'openai-compatible' ? 'root-functions' : 'function');
  const head = { instructions: instructions + '\n\n' + port.instructions, tools: port.tools };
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
    dispatch: (call: FunctionCall, openings: CatalogOpeningContext) =>
      call.name === END_TURN_FUNCTION.name
        ? { kind: 'end' as const }
        : port.dispatch(call, openings),
  };
}
