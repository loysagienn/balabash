// The Project frame: the Renovation project of the demo workspace, opened on
// a file of its folder — the header, the project's threads (the one at work
// and the finished ones the snapshot holds, under the project's whole count),
// and the file area rooted at the folder: the three pinned files, the
// listing with the file's row selected and the file's preview beside it.
// The threads are the workspace's (workspace.ts); the count of all of them
// and the file area are the console's second data layer, so the frame's
// query cache holds what the server would answer: the first page of the
// project's threads with its counts, the node of the file, the listing of
// the folder (in the server's order — folders, then files, by name) and the
// file's text under its version.

import type { ThreadsResponse, WorkspaceFileMeta, WorkspaceFolderMeta, WorkspaceNodeResponse } from '../../api/contract.ts';
import type { EtaggedText } from '../../console/lib/api/index.ts';
import { readRoute } from '../../console/lib/router/routes.ts';
import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { AS_OF_SEQ, DAY, HOUR, ME, MINUTE, clock, dayAt, workspaceEvents, workspaceQueries, workspaceSnapshot } from './workspace.ts';
import type { Clock } from './workspace.ts';

const PROJECT = 'renovation';
const FILE = 'work-schedule.md';
const OPEN = `${PROJECT}/${FILE}`;

// The schedule the manager left, its dates counted from today.
function workSchedule(at: Clock): string {
  const day = (ahead: number) => at.ahead(ahead * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  return `# Work schedule

| stage | who | when |
| --- | --- | --- |
| Demolition, debris removal | Remont Plus | done |
| Electrical rough-in | Volt Service | ${day(6)} – ${day(11)} |
| Plumbing rough-in | Aqua Line | ${day(8)} – ${day(12)} |
| Screed and plaster | Remont Plus | ${day(13)} – ${day(24)} |
| Tiling: bathroom, kitchen | Tile Studio | ${day(26)} – ${day(34)} |
| Painting and flooring | Remont Plus | ${day(35)} – ${day(46)} |

## Open questions

- Electrical: the estimates differ by ₽84,000 — the contractor was asked for a breakdown.
- Tiles are ordered; delivery is confirmed for the week before tiling.
`;
}

function folder(name: string, modified: Date, directoryCount: number, fileCount: number): WorkspaceFolderMeta {
  return { path: `${PROJECT}/${name}`, modifiedAt: modified.toISOString(), directoryCount, fileCount };
}

function file(name: string, sizeBytes: number, modified: Date, mediaType: string, title: string | null, description: string | null = null): WorkspaceFileMeta {
  return { path: `${PROJECT}/${name}`, sizeBytes, modifiedAt: modified.toISOString(), title, description, mediaType };
}

export function projectDemo(): ConsoleDemo {
  const at = clock();
  const schedule = file(FILE, 3_480, dayAt(at, 1, 18, 40), 'text/markdown', 'Stages and dates', 'combined schedule across contractors. Left by the manager.');

  const listing: WorkspaceNodeResponse = {
    kind: 'dir',
    path: PROJECT,
    directories: ['estimates', 'photos'],
    folders: [folder('estimates', at.ago(2 * HOUR + 12 * MINUTE), 0, 4), folder('photos', at.ago(6 * DAY), 3, 0)],
    files: [
      file('AGENTS.md', 1_240, at.ago(12 * DAY), 'text/markdown', 'Project entry: folder map and rules'),
      file('budget.csv', 6_900, at.ago(2 * DAY), 'text/csv', 'Budget by stage: planned and paid'),
      file('floor-plan.pdf', 1_840_000, at.ago(41 * DAY), 'application/pdf', 'Floor plan with measurements'),
      file('inbox.md', 2_150, at.ago(7 * MINUTE), 'text/markdown', 'Inbox notes · 3 entries'),
      file('journal.md', 14_600, dayAt(at, 1, 23, 4), 'text/markdown', 'Project history'),
      schedule,
    ],
  };

  const node: WorkspaceNodeResponse = { kind: 'file', path: OPEN, file: schedule };
  const text: EtaggedText = { text: workSchedule(at), etag: '"work-schedule-1"' };
  // The first page of the project's threads as the count is read off it:
  // fourteen in all, exact at the snapshot's seq.
  const total: ThreadsResponse = { threads: [], nextCursor: null, counts: { active: 1, completed: 12, failed: 0, cancelled: 1 }, countsAsOfSeq: AS_OF_SEQ };

  return {
    route: readRoute(`/projects/${PROJECT}/files/${FILE}`),
    me: ME,
    snapshot: workspaceSnapshot(at),
    events: workspaceEvents(at),
    queries: [
      ...workspaceQueries(at),
      { key: ['thread-total', null, PROJECT, null], data: total },
      { key: ['workspace', OPEN], data: node },
      { key: ['workspace', PROJECT], data: listing },
      { key: ['workspace-text', OPEN, schedule.modifiedAt], data: text },
    ],
  };
}
