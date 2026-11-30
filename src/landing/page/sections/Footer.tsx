// The footer. Its paragraph — what the service is, who uses it and what it
// does with the operator's accounts — the link to the Privacy Policy and
// the contact address are what the verification of the Google OAuth
// branding reads on the home page of the domain: they stay as they are.
// On a phone the choice of the color theme is here.

import { ICON_URL, REPOSITORY } from '../blocks.tsx';
import { ThemePicker } from './ThemePicker.tsx';

const PRIVACY = 'https://balabash.app/privacy';

export function Footer() {
  return (
    <footer className="lp-foot">
      <div className="lp-wrap lp-foot-in">
        <div className="lp-foot-links lp-foot-about">
          <span className="lp-brand">
            <img src={ICON_URL} alt="" width="28" height="28" loading="lazy" />
            <span>Balabash</span>
          </span>
          <p>
            Balabash is a personal, self-hosted AI assistant. This installation runs on its operator's own server and is used by its operator only — it is not a public service, and there is no sign-up. With the operator's permission, Balabash can connect to the operator's own accounts — for example Gmail — to search and read mail, prepare drafts and send messages on the operator's request. How Balabash handles data from these accounts is described in the <a href={PRIVACY}>Privacy Policy</a>.
          </p>
        </div>
        <div className="lp-foot-links">
          <a href={REPOSITORY}>github.com/loysagienn/balabash</a>
          <a href={PRIVACY}>Privacy Policy</a>
          <a href="mailto:loysagienn@gmail.com">loysagienn@gmail.com</a>
          <span>© 2026 Vladimir Afanasev</span>
          <ThemePicker place="foot" />
        </div>
      </div>
    </footer>
  );
}
