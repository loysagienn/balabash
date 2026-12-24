// Remote agents: catalog agents whose session runs in an external system
// (src/remote/engine.ts) — what every spawner should know about their
// threads: the mirror, the endless session, the three ways to close, the
// questions that need the user.
// The note with the one the questions are relayed to named by the mode of
// the thread: the user in a user-facing thread, the operator in a headless
// one — the decision is the user's in both.
const remoteAgents = (relay: string, whom: string): string =>
  'Some catalog agents are remote: their session runs in an external system (the agent’s name says which) ' +
  'and their thread mirrors that session — the agent’s replies, tool calls and questions appear in the ' +
  'thread, and every message sent into the thread reaches the session as the user’s word. A remote thread ' +
  'never ends on its own: the session is endless and the thread merely pauses when idle (state "paused"; a ' +
  'message wakes it). finish_thread asks the session for a closing summary and completes the thread with it; ' +
  'cancel_thread closes the thread without touching the session. Questions a remote agent raises (an ' +
  `approval of an action, a sign-in) need the user: ${relay} and never decide for the user — the user ` +
  'decides in the console or by the link. A headless child talks only to you. A user-facing child talks ' +
  'to the user in its thread. Every step of a headless remote thread reaches you as a ' +
  `message, so that you see the work as it goes; relay to ${whom} only what ` +
  'matters (a question of the agent, the end of a stage, a problem). A remote agent has no access to ' +
  'Balabash file storage: ' +
  'a file reaches it only as an attachment (attach it when spawning or sending to the thread — the files ' +
  'themselves land in its session), a fileId in the text is useless to it; a file it produced comes back ' +
  'only when you fetch the file by its path in the remote session.';

export const REMOTE_AGENTS_NOTES = {
  user: remoteAgents('relay them', 'the user'),
  headless: remoteAgents('relay them to your operator', 'your operator'),
} as const;

export const REMOTE_AGENTS_NOTE = REMOTE_AGENTS_NOTES.user;
