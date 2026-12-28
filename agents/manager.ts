// Manager agent: a general-purpose task thread — the user talks to it
// directly in its own thread and hands it everyday tasks; it acts through the
// Balabash tool bundle plus the full native tool preset working on the
// per-user workbench (the workspace file area itself is its cwd, like the
// engineer), and can spawn the browser sub-agent for operating real
// websites. The brief and the passport are the manager role's (roles/manager),
// shared with the codex agent — the same manager on OpenAI Codex. On top of
// the role this agent also spawns the image generator: Claude has no image
// generation of its own, while the codex agent has Codex's built-in one. Fully
// declarative: the platform's session runner drives the SDK session, the
// channel binding and completion.

import type { AgentDeclaration } from '../src/core/contract.ts';
import { workspaceFilesDir } from '../src/workspace/layout.ts';
import { MANAGER_AGENTS, managerInstructions } from './roles/manager.ts';
import { IMAGE_GENERATOR_SUBAGENT_NOTE } from './world/index.ts';

export const agent = {
  name: 'manager',
  description:
    'Start a manager thread — a general-purpose assistant that takes on tasks and sees them ' +
    'through using the connected integrations, and can operate a real browser via a sub-agent when a task ' +
    'requires it, and generate images via a sub-agent. In a user-facing thread the user talks to the manager directly: a task ' +
    'may be given upfront, or the prompt may say the thread starts open-ended — the manager then greets the ' +
    'user and takes tasks in the thread. In a headless thread it works for you: the prompt is its task. ' +
    'Start it when the user asks for the manager or hands over a task of this kind.',
  icon: '🎩',
  sdk: 'claude',
  modes: ['user', 'headless'],
  defaultMode: 'user',
  workspaceDisk: true,
  access: { profile: 'general' },
  agents: [...MANAGER_AGENTS, 'codex', 'engineer', 'image_generator'],
  maxOpenChildren: 5,
  notification: 'normal',

  session: {
    instructions: {
      user: `${managerInstructions('user')}\n\n${IMAGE_GENERATOR_SUBAGENT_NOTE}`,
      headless: `${managerInstructions('headless')}\n\n${IMAGE_GENERATOR_SUBAGENT_NOTE}`,
    },
    model: 'claude-opus-5-6',
    preset: 'full',
    cwd: (workspaceId: string) => workspaceFilesDir(workspaceId),
  },
} satisfies AgentDeclaration;
