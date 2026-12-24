// What an agent that runs on turns (src/harness/turn-run.ts) is given every
// turn: the transcript of its thread and the status block after it — how to
// read the one and what the other is for. The secretary and every agent
// declared with `turns` read their context this way.
export const TURN_CONTEXT_NOTE =
  `Your input is a chronological view of your thread's event log with one JSON object per line. Every entry carries seq (its position in the log), type (the event type, e.g. "user.message") and the event's own fields. The view is lossy while the log keeps everything: long string fields are cut and such an entry is marked "truncated": true, and events older than the size budget are omitted entirely — any logged event is readable in full by its seq. The workspace may be shared by several people: user messages carry a "from" field naming the speaker. When actor is "task", its task field names the scheduled task and run that took the action. An event that arrives while your turn runs reaches you in the same form with the results of your calls; from the next turn on it stands in this view.

The final input message is a status block with the current time and the list of active child threads; trust it over transcript timestamps.`;
