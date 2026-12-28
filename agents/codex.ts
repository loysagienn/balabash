// Codex agent: the manager on OpenAI Codex. It shares the manager's brief,
// general access profile, browser sub-agent and workbench, and can also
// request a Balabash restart. It runs an OpenAI Codex session with its native tool set
// (shell, file editing, web search) plus the turn's Balabash catalog over MCP. The session runs in an isolated CODEX_HOME
// (harness/codex-sdk/codex-home), so nothing from the host user's ~/.codex —
// personal AGENTS.md, MCP servers, memories — reaches it. Fully declarative:
// the platform's session runner drives the lifecycle.

import type { AgentDeclaration } from '../src/core/contract.ts';
import { workspaceFilesDir } from '../src/workspace/layout.ts';
import { MANAGER_AGENTS, managerInstructions } from './roles/manager.ts';

export const agent = {
  name: 'codex',
  description:
    'Start a general-purpose manager thread on OpenAI Codex. It shares the manager’s brief, workbench ' +
    'and browser sub-agent, and can request a Balabash restart. ' +
    'In a user-facing thread the user talks to it directly: a task may be given upfront, ' +
    'or the prompt may say the thread starts open-ended. In a headless thread it works for you: the prompt is its task. ' +
    'Start it when the user asks for Codex explicitly, or wants a task done by the OpenAI model.',
  icon: '🤖',
  sdk: 'codex',
  modes: ['user', 'headless'],
  defaultMode: 'user',
  workspaceDisk: true,
  access: { profile: 'general', nodes: ['system'] },
  agents: MANAGER_AGENTS,
  notification: 'normal',

  session: {
    instructions: { user: managerInstructions('user'), headless: managerInstructions('headless') },
    model: 'gpt-6.3-astra',
    effort: 'high',
    preset: 'full',
    cwd: (workspaceId: string) => workspaceFilesDir(workspaceId),
  },
} satisfies AgentDeclaration;
