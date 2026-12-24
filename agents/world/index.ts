// The world library: canonical fragments of world knowledge — how Balabash
// itself works — one fragment per file, plain exported strings, zero
// machinery. The rule of the instruction layer: every fact has exactly one
// owner; a world fact's owner is its fragment here, and every prompt or tool
// description where the fact appears imports it instead of retelling it.
// Fragments are written neutrally to the consumer: any agent prompt, the
// coordinator instructions and tool descriptions may import them. Assembly is
// by hand — the author of a prompt picks the fragments that agent's situation
// needs.
//
// A fragment that names the one the agent talks to in its thread comes in two
// texts, by the mode of the thread (`*_NOTES.user`, `*_NOTES.headless`): the
// user in a user-facing thread, the operator — the agent that started the
// thread — in a headless one. An agent of both modes builds its two prompts
// from them; the bare `*_NOTE` is the user-facing text.

export { ARTIFACTS_NOTE, ARTIFACTS_NOTES } from './artifacts.ts';
export { BALABASH_PREAMBLE, BALABASH_PREAMBLES } from './preamble.ts';
export { BLOCKED_PATH_NOTE, BLOCKED_PATH_NOTES } from './blocked-path.ts';
export { BROWSER_SUBAGENT_NOTE } from './browser-subagent.ts';
export { IMAGE_GENERATOR_SUBAGENT_NOTE } from './image-generator-subagent.ts';
export { OUTPUT_NOTE, OUTPUT_NOTES } from './output.ts';
export { PROJECTS_NOTE, PROJECTS_WORLD_NOTE } from './projects.ts';
export { REMOTE_AGENTS_NOTE, REMOTE_AGENTS_NOTES } from './remote-agents.ts';
export {
  BROWSER_RELAUNCHED_NOTE,
  SESSION_RESUMED_IDLE_NOTE,
  SESSION_RESUMED_INTERRUPTED_NOTE,
  USER_BROWSER_SESSION_ENDED_NOTE,
} from './session-resume.ts';
export { HEADLESS_THREAD_NOTE, THREAD_DIALOGUE_NOTE } from './thread-dialogue.ts';
export { TURN_CONTEXT_NOTE } from './turn-context.ts';
export { WORKBENCH_NOTE, WORKBENCH_NOTES } from './workbench.ts';
