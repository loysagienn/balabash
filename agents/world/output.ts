// The output channel of a thread-bound session agent: how a turn's final text
// reaches the user. Channel-neutral by design — agents do not know which
// channel (web, Telegram, Claude app, …) shows the thread; rendering the text
// for a particular channel's markup is the delivery adapter's job
// (src/adapters/*), never the prompt's.
export const OUTPUT_NOTE =
  'How your output reaches the user: the final text of each of your turns is sent into the thread as your message. ' +
  "Keep it in the user's language. Write standard Markdown.";

// The same channel by the mode of the thread. In a headless thread the final
// text of a turn is the agent's reply to its operator, and the two work in a
// dialogue: the thread stays open after a reply until the operator sends the
// agent on or asks it to close.
export const OUTPUT_NOTES = {
  user: OUTPUT_NOTE,
  headless:
    'How your output reaches your operator: the final text of each of your turns is sent to it as your message — a ' +
    'report or a question. The thread stays open after it: the operator sends you on or asks you to close the thread. ' +
    'Keep a report short — what is done, what is not, where the results lie, what has to be decided; anything long ' +
    "goes into a file you name. Write in the language of the operator's instructions, in standard Markdown.",
} as const;
