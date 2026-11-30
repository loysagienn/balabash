// The header of the page: the brand, the links to the sections, the choice
// of the color theme and the repository. It stays at the top of the window
// while the page scrolls.

import { Btn } from '../../../console/ui/Btn/Btn.tsx';
import { GithubMark, ICON_URL, REPOSITORY } from '../blocks.tsx';
import { ThemePicker } from './ThemePicker.tsx';

export function Header() {
  return (
    <header className="lp-top">
      <div className="lp-wrap lp-top-in">
        <a className="lp-brand" href="#top">
          <img src={ICON_URL} alt="" width="28" height="28" />
          <span>Balabash</span>
        </a>
        <nav className="lp-nav" aria-label="Sections">
          <a className="lp-nav-i" href="#agents">Agents</a>
          <a className="lp-nav-i" href="#capabilities">Capabilities</a>
          <a className="lp-nav-i" href="#architecture">Architecture</a>
          <a className="lp-nav-i" href="#self-host">Self-host</a>
          <ThemePicker place="top" />
          <Btn
            className="lp-gh"
            href={REPOSITORY}
            label={
              <>
                <GithubMark />
                <span>GitHub</span>
              </>
            }
          />
        </nav>
      </div>
    </header>
  );
}
