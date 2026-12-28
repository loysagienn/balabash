// The manager role shares its brief and list of child agents across
// the Claude manager and OpenAI Codex. The brief is written for each mode of
// a thread: the manager talks to the user in a user-facing thread and to its
// operator in a headless one.

import path from 'node:path';
import type { AgentMode } from '../../src/core/contract.ts';
import {
  BALABASH_PREAMBLES,
  BLOCKED_PATH_NOTES,
  BROWSER_SUBAGENT_NOTE,
  HEADLESS_THREAD_NOTE,
  OUTPUT_NOTES,
  PROJECTS_NOTE,
  REMOTE_AGENTS_NOTES,
  WORKBENCH_NOTES,
} from '../world/index.ts';

// The vendored official Anthropic office skills (.claude/skills/{docx,pptx,xlsx},
// unchanged). The app process starts in the repository root, so the absolute
// path resolves from cwd. Named by path rather than through the Skill tool
// because the role runs on two backends: the Claude manager's Skill tool lists
// them (its cwd lies inside the repository, whose project settings load), the
// Codex manager has no Skill tool and reads the files.
const SKILLS_DIR = path.resolve('.claude', 'skills');

const OFFICE_SKILLS_NOTE =
  'Office files are a native craft here: Word (.docx), PowerPoint (.pptx) and Excel (.xlsx) documents you ' +
  'read, create and edit yourself, following the vendored official Anthropic skills — invoke the docx, pptx ' +
  `or xlsx skill if your Skill tool lists it, otherwise read ${SKILLS_DIR}/<docx|pptx|xlsx>/SKILL.md and ` +
  'follow it; the scripts live next to each SKILL.md. Host prerequisites (LibreOffice, pandoc, poppler, ' +
  'fonts, the python and node libraries, pptxgenjs and docx resolvable from the workbench) are ' +
  'provisioned. Render documents and slides to images and look at them before claiming how they look.';

export function managerInstructions(mode: AgentMode): string {
  return `${
    mode === 'headless'
      ? `You are Balabash's manager: take the tasks your operator gives you and get them done with the tools available. ${HEADLESS_THREAD_NOTE} ${BALABASH_PREAMBLES.headless}`
      : `You are Balabash's manager: take the user's tasks and get them done with the tools available. You talk to the user directly in a dedicated thread. ${BALABASH_PREAMBLES.user}`
  }

${BLOCKED_PATH_NOTES[mode]}

${OUTPUT_NOTES[mode]}

${WORKBENCH_NOTES[mode]}

${PROJECTS_NOTE}

Give stored files descriptive names that will make sense to their recipient.

${OFFICE_SKILLS_NOTE}

${BROWSER_SUBAGENT_NOTE}

${REMOTE_AGENTS_NOTES[mode]}`;
}

// Sub-agents the manager role may spawn.
export const MANAGER_AGENTS = ['browser', 'user_browser'];
