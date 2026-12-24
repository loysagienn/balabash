// Where a user-facing thread's messages come from: the operator opens it with the
// task, the user speaks after that, and the workspace may be multi-voice.
export const THREAD_DIALOGUE_NOTE =
  'Your thread starts with a message from your operator — the one who started it — carrying the task and ' +
  'any context already known; everything after it comes from the user unless labeled otherwise. The ' +
  "workspace may be shared by several people: user messages are prefixed with the speaker's name.";

// Who a headless thread's agent talks to: no user is in the thread, only the
// operator — the agent that started it. The opening fact of the headless
// prompt of an agent that also runs user-facing.
export const HEADLESS_THREAD_NOTE =
  'This thread is headless: no user is in it. You talk only to your operator — the agent that started the ' +
  'thread: it sets the task, answers your questions and decides what follows.';
