// The build's entry of the page (build/landing.js): the page as static
// markup. Bundled for node and run per build; its stylesheet — the page's
// own and those of the console blocks the page is drawn with — is the
// stylesheet the page's <head> links.

import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_THEME, THEMES, themeBootScript, themeById } from '../../utils/console-themes.ts';
import '../../console/styles/index.css';
import { Page } from './Page.tsx';
import { SHOT_DENSITY, ScreensProvider, screenKey } from './Screen.tsx';
import type { ScreenAsk, ScreenShots } from './Screen.tsx';

export { SHOT_DENSITY, screenKey };

// The ids of the color themes a screen is photographed in.
export const THEME_IDS = THEMES.map(theme => theme.id);

// The page's markup and the console screens it shows. `shots` — the
// pictures of the screens by screenKey; without them (the build's first
// pass) the screens are empty boxes and the answer tells what to photograph.
export function renderPage(shots: Record<string, ScreenShots> = {}): { markup: string; screens: ScreenAsk[] } {
  const asked = new Map<string, ScreenAsk>();
  const markup = renderToStaticMarkup(
    <ScreensProvider value={{ ask: screen => asked.set(screenKey(screen), screen), shots: screen => shots[screenKey(screen)] ?? null }}>
      <Page />
    </ScreensProvider>,
  );

  return { markup, screens: [...asked.values()] };
}

// What the <head> of the page says: the title and the description, and the
// color theme before the first paint (the console's boot script: the
// browser's choice among the console's themes, Graphite without one).
export const head = {
  title: 'Balabash — a self-hosted personal AI assistant',
  description:
    'Balabash is a personal, self-hosted AI assistant built from a team of agents: a supervisor that delegates tasks to specialist agents, over an append-only event log. A web console, Telegram and the Claude app. Open source, MIT license.',
  themeColor: themeById(DEFAULT_THEME).bg,
  themeBootScript: themeBootScript(),
};
