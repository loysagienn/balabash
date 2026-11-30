// Self-host: what an installation needs, the commands that start one and
// the two documents that say the rest.

import { Btn } from '../../../console/ui/Btn/Btn.tsx';
import { Code } from '../../../console/ui/atoms/atoms.tsx';
import { Glyph, REPOSITORY } from '../blocks.tsx';

// The lines of the shell: a command (after the prompt) or a comment.
const SHELL: Array<{ command: string } | { text: string } | { comment: string }> = [
  { command: 'git clone \\' },
  { text: '    https://github.com/loysagienn/balabash.git' },
  { command: 'cd balabash && npm install' },
  { command: 'cp .env.example .env' },
  { comment: '  # DATABASE_URL, CONSOLE_DOMAIN, HTTP_PORT,' },
  { comment: "  # SESSION_PEPPER, the supervisor's API key" },
  { command: 'npx playwright install chromium' },
  { command: 'npm run supervise' },
  { comment: '  # build, migrate, run under the watchdog' },
];

export function SelfHost() {
  return (
    <section className="lp-sec" id="self-host">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Self-host</span>
          <h2 className="lp-h2">Installing your own instance</h2>
          <p className="lp-lead">One Node.js process and a PostgreSQL database on your server, using the host's own model logins. Each installation is independent; there is no hosted service.</p>
        </div>
        <div className="lp-host">
          <div>
            <ul className="lp-req">
              <li>
                <Glyph name="check" />
                <span>
                  <b>Linux host</b> with Node.js ≥ 24, PostgreSQL 16 and <Code>python3</Code>
                </span>
              </li>
              <li>
                <Glyph name="check" />
                <span>
                  <b>A domain</b> for the console behind a TLS reverse proxy
                </span>
              </li>
              <li>
                <Glyph name="check" />
                <span>
                  <b>An OpenAI or Anthropic API key</b> for the supervisor
                </span>
              </li>
              <li>
                <Glyph name="check" />
                <span>
                  <b>Host logins</b> for the agents: Claude Code signed in (Claude agents), a ChatGPT login (codex, image_generator)
                </span>
              </li>
              <li data-opt="">
                <Glyph name="plus" />
                <span>
                  <b>Optional:</b> a Telegram bot and a forum group, an S3-compatible bucket, Chromium for the browser agent
                </span>
              </li>
            </ul>
            <div className="lp-note">
              <Glyph name="triangle-alert" />
              <span>Balabash is built for its operator’s own use and changes often, partly through its own engineer agent. Expect rough edges.</span>
            </div>
          </div>
          <div>
            <figure className="lp-term">
              <div className="lp-term-h">
                <i className="lp-dot" />
                <i className="lp-dot" />
                <i className="lp-dot" />
                <span>shell on your server</span>
              </div>
              <pre>
                {SHELL.map((line, index) =>
                  'command' in line ? (
                    <span className="ln" key={index}>
                      <span className="p">$ </span>
                      {line.command}
                    </span>
                  ) : 'comment' in line ? (
                    <span className="ln c" key={index}>
                      {line.comment}
                    </span>
                  ) : (
                    <span className="ln" key={index}>
                      {line.text}
                    </span>
                  ),
                )}
              </pre>
            </figure>
            <div className="lp-after">
              <p className="lp-p">
                Open <Code>{'https://<your domain>/login'}</Code> — the operator's sign-in code is printed to the server log. Integrations, OAuth clients and API keys are added later from the console's Connections page.
              </p>
              <div className="lp-docs">
                <Btn
                  href={`${REPOSITORY}/blob/main/SETUP.md`}
                  label={
                    <>
                      <Glyph name="file-text" />
                      <span>SETUP.md — install and operate</span>
                    </>
                  }
                />
                <Btn
                  href={`${REPOSITORY}/blob/main/DEVELOPMENT.md`}
                  label={
                    <>
                      <Glyph name="code" />
                      <span>DEVELOPMENT.md — work on the code</span>
                    </>
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
