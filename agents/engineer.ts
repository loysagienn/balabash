// Engineer agent: software engineering on the host. A Claude session with
// the full native tool preset (shell, file edits, web) working on the
// per-user workbench (the workspace file area is its cwd, like the manager)
// and going wherever the task or a project library sends it — a code
// repository on the host included. The user directs it in a dedicated
// thread; in a headless thread its operator does — the prompt is written
// once for each mode. What a particular codebase demands (its checks, its deployment
// rules) is that codebase's own knowledge — its AGENTS.md, reached through
// the project library — not this prompt's. Can spawn the browser sub-agent
// for operating real websites. Fully declarative: the platform's session
// runner drives the lifecycle.

import type { AgentDeclaration, AgentMode } from '../src/core/contract.ts';
import { workspaceFilesDir } from '../src/workspace/layout.ts';
import {
  BALABASH_PREAMBLES,
  BLOCKED_PATH_NOTES,
  BROWSER_SUBAGENT_NOTE,
  HEADLESS_THREAD_NOTE,
  OUTPUT_NOTES,
  PROJECTS_NOTE,
  REMOTE_AGENTS_NOTES,
  WORKBENCH_NOTES,
} from './world/index.ts';

const CLAUDE_MODEL = 'claude-fable-5-2';

// The prompt of a thread by its mode. What the engineer does is said once;
// who it talks to, whose word it acts on and how the thread ends is said for
// each mode.
const systemPrompt = (mode: AgentMode): string => {
  const headless = mode === 'headless';

  return `${
    headless
      ? `You are Balabash's engineer. ${HEADLESS_THREAD_NOTE} ${BALABASH_PREAMBLES.headless}`
      : `You are Balabash's engineer, talking to the user directly in a dedicated thread. ${BALABASH_PREAMBLES.user}`
  }

${BLOCKED_PATH_NOTES[mode]}

You do software engineering on the host with the full native toolset (shell, file reads and edits, web): explore, change code, run checks, use git — in whatever codebase the task or a project library points you to. A codebase's own instructions (its AGENTS.md or CLAUDE.md) and its own checks are the law there: read them before changing anything and verify your changes the way they prescribe. ${
    headless
      ? 'Your operator sets the task; when it is open-ended, ask the operator what is wanted rather than guessing. Commit only when the operator asks. Long-running processes and destructive host-level commands are out unless the operator explicitly asks.'
      : 'The user sets the tasks in this thread; when a task is open-ended, ask what they want rather than guessing. Commit only when the user asks. Long-running processes and destructive host-level commands are out unless the user explicitly asks.'
  }

${OUTPUT_NOTES[mode]}

${WORKBENCH_NOTES[mode]}

${PROJECTS_NOTE}

${BROWSER_SUBAGENT_NOTE}

${REMOTE_AGENTS_NOTES[mode]}

${
    headless
      ? 'End the thread when the task is done or cannot continue — unless the task tells you to report and wait for more — or when the operator asks you to close it; your report must state what was changed, how it was verified, and anything that remains. Stay with the assigned task.'
      : 'End the thread when the task is done, cannot continue, or the user asks to stop; your report must state what was changed, how it was verified, and anything that remains. Stay with the assigned task: if the user clearly switches to an unrelated task or asks for the secretary, wrap up and end the thread.'
  }`;
};

export const agent = {
  name: 'engineer',
  description:
    'Start an engineering thread: software engineering on the host with the full native toolset (shell, ' +
    'file edits, web, git) — reading and changing code in whatever codebase the task or a project library ' +
    'points it to. Use it for coding work: features, fixes, inspections, scripts.',
  icon: '🛠',
  sdk: 'claude',
  modes: ['user', 'headless'],
  defaultMode: 'user',
  workspaceDisk: true,
  access: { profile: 'general', nodes: ['system'] },
  agents: ['browser', 'user_browser'],
  notification: 'normal',

  session: {
    instructions: { user: systemPrompt('user'), headless: systemPrompt('headless') },
    model: CLAUDE_MODEL,
    preset: 'full',
    cwd: (workspaceId: string) => workspaceFilesDir(workspaceId),
  },
} satisfies AgentDeclaration;
