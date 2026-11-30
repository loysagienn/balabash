// A console screen on the page: a picture of the console itself — the
// frame of that name (demo/) at the size of the window it is drawn for,
// photographed by the build in every color theme (build/landing.js). The
// page holds one image per theme and its stylesheet shows the one of the
// page's theme; the others are not fetched until their theme is chosen
// (lazy images that are not displayed). The box has the picture's
// proportions from the start, so nothing moves when it arrives.
//
// The page is rendered twice per build. The first pass has no pictures yet:
// each screen only reports itself, and that is how the build learns what to
// photograph. The second pass gets the pictures.

import { createContext, useContext } from 'react';
import { THEMES } from '../../utils/console-themes.ts';
import type { ThemeId } from '../../utils/console-themes.ts';
import type { DemoName } from '../demo/index.ts';

export type ScreenAsk = { name: DemoName; width: number; height: number };

// The pictures of one screen: the address of the image of each theme.
export type ScreenShots = Record<ThemeId, string>;

export type Screens = {
  // Called by every screen the page renders.
  ask: (screen: ScreenAsk) => void;
  // The pictures of a screen, when the build has taken them.
  shots: (screen: ScreenAsk) => ScreenShots | null;
};

// How many device pixels of the picture stand for one CSS pixel of the window.
export const SHOT_DENSITY = 2;

export function screenKey({ name, width, height }: ScreenAsk): string {
  return `${name}-${width}x${height}`;
}

const ScreensContext = createContext<Screens | null>(null);

export const ScreensProvider = ScreensContext.Provider;

type Props = ScreenAsk & {
  label: string;
};

export function Screen({ name, width, height, label }: Props) {
  const screens = useContext(ScreensContext);

  if (!screens) {
    throw new Error('Screen: no ScreensProvider above');
  }

  screens.ask({ name, width, height });

  const shots = screens.shots({ name, width, height });

  return (
    <span className="lp-screen" role="img" aria-label={label} style={{ aspectRatio: `${width} / ${height}` }}>
      {shots
        ? THEMES.map(theme => (
            <img key={theme.id} data-theme={theme.id} src={shots[theme.id]} width={width * SHOT_DENSITY} height={height * SHOT_DENSITY} alt="" loading="lazy" decoding="async" />
          ))
        : null}
    </span>
  );
}
