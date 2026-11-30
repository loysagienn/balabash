// The choice of the color theme: one small button per theme of the console
// (src/utils/console-themes.ts), each a sample drawn in its own theme —
// data-bb-theme on the sample, the way the console's Settings draw their
// previews. The markup is the contract with the page's script
// (client/main.ts): it finds the buttons by data-theme-choice, sets the
// theme and marks the chosen one with aria-pressed. The page shows the
// picker twice — in the header and, on a phone, where the header has no
// room for it, in the footer; `place` says which one this is.

import { THEMES } from '../../../utils/console-themes.ts';

export function ThemePicker({ place }: { place: 'top' | 'foot' }) {
  return (
    <div className="lp-themes" data-place={place} role="group" aria-label="Color theme">
      {place === 'foot' ? <span className="lp-themes-l">Theme</span> : null}
      {THEMES.map(theme => (
        <button key={theme.id} type="button" className="lp-theme" data-theme-choice={theme.id} aria-pressed="false" aria-label={`${theme.name} theme`} title={theme.name}>
          <span className="lp-theme-sw" data-bb-theme={theme.id} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
