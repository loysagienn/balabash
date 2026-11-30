// The Apps frame: the mini-apps of the demo workspace — two published, two
// kept to the owner, one with a broken manifest. The list is the snapshot's.
// The screen asks for the listing again when it is entered; the snapshot's
// rows stay while that read is out, so the frame needs no answer of it.

import { readRoute } from '../../console/lib/router/routes.ts';
import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { ME, clock, workspaceQueries, workspaceSnapshot } from './workspace.ts';

export function appsDemo(): ConsoleDemo {
  const at = clock();

  return { route: readRoute('/apps'), me: ME, snapshot: workspaceSnapshot(at), queries: workspaceQueries(at) };
}
