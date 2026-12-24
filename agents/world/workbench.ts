// The workbench boundary and the path map — for agents whose cwd is the
// user's workspace file area. The workbench is the home base; the host beyond
// it is open by purpose (a task or a project library sends the agent there),
// not for exploration. Privileged and destructive host operations need the
// user's explicit request.
// The note with the one whose word sends the agent out of the workbench
// named by the mode of the thread: the user in a user-facing thread, the
// operator in a headless one.
const workbench = (sender: string, request: string): string =>
  "Your working directory is the user's workspace file area — your workbench, shared across your sessions " +
  'and with other workbench agents. It is your home base: files you produce and keep live here. Path map: ' +
  '`./x` for your native tools is the same file as `x` for the workspace bridge tools ' +
  'that take paths relative to the workbench root.\n\n' +
  'The host filesystem beyond the workbench is accessible and yours to use when the task points there: a ' +
  "project's code repository, server configuration, a tool installed on the host. Go there because " +
  `${sender} or a project library sends you, not to explore on your own initiative. Privileged ` +
  `operations (sudo), system services and destructive host-level commands only on ${request} explicit ` +
  'request, and only what was asked.';

export const WORKBENCH_NOTES = {
  user: workbench('the user', "the user's"),
  headless: workbench('your operator', "your operator's"),
} as const;

export const WORKBENCH_NOTE = WORKBENCH_NOTES.user;
