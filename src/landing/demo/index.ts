// The console frames of the landing, by the name a screen of the page asks
// for (page/Screen.tsx): each is the demo workspace opened on one screen.

import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { appsDemo } from './apps.ts';
import { filesDemo } from './files.ts';
import { homeDemo } from './home.ts';
import { projectDemo } from './project.ts';
import { systemDemo } from './system.ts';
import { threadDemo } from './thread.ts';

export const DEMOS = {
  home: homeDemo,
  thread: threadDemo,
  files: filesDemo,
  apps: appsDemo,
  project: projectDemo,
  system: systemDemo,
} satisfies Record<string, () => ConsoleDemo>;

export type DemoName = keyof typeof DEMOS;

export function isDemoName(value: string): value is DemoName {
  return Object.hasOwn(DEMOS, value);
}
