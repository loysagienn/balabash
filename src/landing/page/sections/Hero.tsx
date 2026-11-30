// The first screen: what Balabash is, the repository, and the console
// itself — the home screen with an engineer's thread on a phone over its
// corner.

import { Btn } from '../../../console/ui/Btn/Btn.tsx';
import { Code, Pulse } from '../../../console/ui/atoms/atoms.tsx';
import { GithubMark, Glyph, REPOSITORY, Shot } from '../blocks.tsx';

export function Hero() {
  return (
    <section className="lp-wrap lp-hero" id="top">
      <div className="lp-hero-copy">
        <span className="lp-eyebrow">
          <Pulse />
          <span>Personal · self-hosted · developed live</span>
        </span>
        <h1 className="lp-h1">A self-hosted AI assistant built from a team of agents</h1>
        <p className="lp-lead">Balabash runs on its owner’s server as one Node.js process over an append-only event log. A supervisor agent answers in the main thread and delegates larger tasks to specialist agents — engineer, architect, designer, browser operator — each in its own thread. Interfaces: a web console, a Telegram forum group and the Claude app.</p>
        <div className="lp-ctas">
          <Btn
            className="lp-gh"
            variant="primary"
            href={REPOSITORY}
            label={
              <>
                <GithubMark />
                <span>View on GitHub</span>
              </>
            }
          />
          <Btn
            href="#self-host"
            label={
              <>
                <span>Installation</span>
                <Glyph name="arrow-down" />
              </>
            }
          />
        </div>
        <div className="lp-meta">
          <Code>github.com/loysagienn/balabash</Code>
          <span>TypeScript · Node.js · PostgreSQL · MIT license</span>
        </div>
      </div>
      <div className="lp-stage">
        <div className="lp-glow" aria-hidden="true" />
        <Shot className="lp-shot-main" name="home" width={1440} height={900} label="The Balabash web console: active agent threads, mini-apps, plan limits of the Claude and Codex accounts, active projects" />
        <Shot className="lp-shot-phone" name="thread" width={390} height={844} label="An engineer's thread on a phone: the plan, a running command and the operator's reply" />
      </div>
    </section>
  );
}
