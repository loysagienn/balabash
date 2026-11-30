// The script of the landing page. The page is static HTML and works
// without it; the script adds the choice of the color theme: the picker of
// the page sets one of the console's five themes and the browser keeps the
// choice (src/console/lib/theme — the head's boot script has already
// applied it). The console screens of the page follow by the stylesheet.

import { isThemeId } from '../../utils/console-themes.ts';
import { readTheme, setTheme } from '../../console/lib/theme/index.ts';

const choices = [...document.querySelectorAll<HTMLElement>('[data-theme-choice]')];

function show(): void {
  const theme = readTheme();

  for (const choice of choices) {
    choice.setAttribute('aria-pressed', String(choice.dataset.themeChoice === theme));
  }
}

for (const choice of choices) {
  choice.addEventListener('click', () => {
    const theme = choice.dataset.themeChoice;

    if (isThemeId(theme)) {
      setTheme(theme);
      show();
    }
  });
}

show();
