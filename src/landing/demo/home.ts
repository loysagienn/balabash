// The Home frame: the overview of the demo workspace — the threads at work
// with what each did last, the apps, the sections with their summaries, the
// plan limits of both accounts, the projects in work. Everything but the
// limits is the workspace itself (workspace.ts): the snapshot, its tail, and
// the facts of the system the summaries of Files and System are read from.

import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { ME, clock, limits, workspaceEvents, workspaceQueries, workspaceSnapshot } from './workspace.ts';

export function homeDemo(): ConsoleDemo {
  const at = clock();

  return {
    route: { key: 'home' },
    me: ME,
    snapshot: workspaceSnapshot(at),
    events: workspaceEvents(at),
    queries: [...workspaceQueries(at), { key: ['limits'], data: limits(at) }],
  };
}
