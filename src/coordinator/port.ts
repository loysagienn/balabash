import { createTurnPort } from '../harness/turn-port.ts';
import { secretary } from './index.ts';

// The secretary's turn port: the head of its requests and the dispatcher of
// its calls, as a live turn builds them.
export async function coordinatorPort(workspaceId: string, threadId: string) {
  return createTurnPort(secretary, workspaceId, threadId);
}
