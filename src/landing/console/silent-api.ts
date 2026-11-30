// The Api of a console that is shown, not operated: no call of it ever
// answers. Everything a console frame shows is put into its store and its
// query cache beforehand (ConsoleFrame.tsx); what a screen asks for on top
// of that stays asked.

import type { Api } from '../../console/lib/api/index.ts';

const never = new Promise<never>(() => {});

// Every property is a namespace and a method at once: api.snapshot() and
// api.limits.get() both land here.
function silent(): unknown {
  return new Proxy(() => never, {
    get: (_target, key) => (key === 'then' ? undefined : silent()),
    apply: () => never,
  });
}

export function createSilentApi(): Api {
  return silent() as Api;
}
