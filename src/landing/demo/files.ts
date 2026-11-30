// The Files frame: the file area of the demo workspace, opened on a file of
// the Balabash project's folder — the folder's listing with the file's row
// selected, and the file's preview beside it: the note of the agent that
// left it and the Markdown rendered. The file area is the console's second
// data layer, so the frame's query cache holds what the server would answer:
// the node of the file, the listing of its folder (in the server's order —
// folders, then files, by name) and the file's text under its version.

import type { WorkspaceFileMeta, WorkspaceFolderMeta, WorkspaceNodeResponse } from '../../api/contract.ts';
import type { EtaggedText } from '../../console/lib/api/index.ts';
import { readRoute } from '../../console/lib/router/routes.ts';
import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { DAY, HOUR, MAIN_AGENT, ME, MINUTE, clock, workspaceQueries, workspaceSnapshot } from './workspace.ts';
import type { Clock } from './workspace.ts';

const KB = 1000;
const MB = 1000 * KB;
const GB = 1000 * MB;

const FOLDER = 'balabash';
const OPEN = `${FOLDER}/web-redesign-brief.md`;

const BRIEF = `# Balabash — Web UI: a from-scratch design brief

Design the entire Balabash web interface. A current interface exists, but **we don’t build on it**.

## What to do

1. Visual language: colors on semantic tokens, typography, grid, base components.
2. All screens in two sizes: desktop 1440 and mobile ~390.
3. Key states: loading, empty, error, live update.

> Priority: visual language → shell → home → thread → file area.
`;

function folder(name: string, modified: Date, directoryCount: number, fileCount: number): WorkspaceFolderMeta {
  return { path: `${FOLDER}/${name}`, modifiedAt: modified.toISOString(), directoryCount, fileCount };
}

function file(name: string, sizeBytes: number, modified: Date, mediaType: string, title: string | null, description: string | null = null): WorkspaceFileMeta {
  return { path: `${FOLDER}/${name}`, sizeBytes, modifiedAt: modified.toISOString(), title, description, mediaType };
}

export function filesDemo(): ConsoleDemo {
  const at = clock();
  const brief = file(
    'web-redesign-brief.md',
    6_300,
    at.ago(3 * HOUR + 58 * MINUTE),
    'text/markdown',
    'Web redesign task',
    `for the designer agent: screens, principles, priorities. Left by the ${MAIN_AGENT}.`,
  );

  const listing: WorkspaceNodeResponse = {
    kind: 'dir',
    path: FOLDER,
    directories: ['decisions', 'design'],
    folders: [folder('decisions', at.ago(6 * DAY), 0, 6), folder('design', at.ago(41 * MINUTE), 4, 0)],
    files: [
      file('AGENTS.md', 1_080, at.ago(3 * DAY), 'text/markdown', 'Project entry: folder map and rules'),
      file('home-desktop-approved.png', 225_800, at.ago(2 * HOUR + 29 * MINUTE), 'image/png', 'Approved home screen reference'),
      file('inbox.md', 9_990, at.ago(9 * MINUTE), 'text/markdown', 'Inbox notes · 12 entries'),
      file('journal.md', 22_100, at.ago(DAY), 'text/markdown', 'Project history'),
      file('llm-usage-sept.csv', 48_700, at.ago(7 * DAY), 'text/csv', null),
      brief,
    ],
  };

  const node: WorkspaceNodeResponse = { kind: 'file', path: OPEN, file: brief };
  const text: EtaggedText = { text: BRIEF, etag: '"brief-1"' };

  return {
    route: readRoute(`/workspace/${OPEN}`),
    me: ME,
    snapshot: workspaceSnapshot(at),
    queries: [
      { key: ['workspace', OPEN], data: node },
      { key: ['workspace', FOLDER], data: listing },
      { key: ['workspace-text', OPEN, brief.modifiedAt], data: text },
      ...workspaceQueries(at),
    ],
  };
}
