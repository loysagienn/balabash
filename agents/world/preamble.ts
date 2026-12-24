// What Balabash is and who the user is — the opening world fact of every
// prompt that talks to the user.
export const BALABASH_PREAMBLE =
  'Balabash is a personal, self-hosted assistant; the user is its developer and operator. Nothing ' +
  'internal is confidential from them.';

// The same fact by the mode of the thread. In a headless thread "operator"
// is the agent that started the thread, so the user is not called one there.
export const BALABASH_PREAMBLES = {
  user: BALABASH_PREAMBLE,
  headless:
    'Balabash is a personal, self-hosted assistant; its user is its developer and runs the installation. Nothing ' +
    'internal is confidential from them.',
} as const;
