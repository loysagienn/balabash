// The agent catalog: a card per agent — its avatar as the console draws
// it, its name and the model backend it runs on — and two notes under the
// cards: the backends and the remote agents.

import { Tag } from '../../../console/ui/atoms/atoms.tsx';
import { AgentAvatar, Glyph, SUPERVISOR } from '../blocks.tsx';

const AGENTS = [
  {
    name: SUPERVISOR,
    backend: 'OpenAI · Anthropic',
    text: 'Owns the main thread — the one you talk to. Answers directly, operates tools itself, starts every other agent with a brief and receives their reports; acts on scheduled notes.',
  },
  {
    name: 'manager',
    backend: 'Claude',
    text: 'General-purpose executor over the connected integrations; drives the browser and the image generator through sub-agents.',
  },
  {
    name: 'codex',
    backend: 'Codex',
    text: "The manager's brief on OpenAI Codex: the same tools and workbench, run as a Codex session.",
  },
  {
    name: 'engineer',
    backend: 'Claude',
    text: "Software engineering on the host — shell, files, git — in any repository, Balabash's own included, where it builds and requests its own restart.",
  },
  {
    name: 'architect',
    backend: 'Claude',
    text: 'Architectural reasoning and audits at maximum reasoning effort. Advises, never implements.',
  },
  {
    name: 'designer',
    backend: 'Claude',
    text: 'Design canvases, design systems and decks in Claude Design; checks its renders in its own browser with a fresh-eyes verifier.',
  },
  {
    name: 'gardener',
    backend: 'Claude',
    text: 'One care pass over a project library: drains the inbox into the settled files and the journal, reports every removal.',
  },
  {
    name: 'auth',
    backend: 'Claude',
    text: 'Connects and re-authorizes integrations. Sends links only — credential values never pass through it.',
  },
  {
    name: 'browser',
    backend: 'Claude',
    text: 'Drives a real Chromium through Playwright, headful on a virtual display, so you can watch and take over a login or a CAPTCHA.',
  },
  {
    name: 'user_browser',
    backend: 'Claude',
    text: 'Drives your own Chrome — your logins, your open tabs — through the Balabash extension, in a tab group of its own.',
  },
  {
    name: 'image_generator',
    backend: 'Codex',
    text: "Makes and edits raster images with Codex's built-in image generation; the results arrive as stored files.",
  },
];

export function Agents() {
  return (
    <section className="lp-sec" id="agents">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Agents</span>
          <h2 className="lp-h2">The agent catalog</h2>
          <p className="lp-lead">Each agent is a declaration — its model backend, prompt, tools and the agents it may start. The platform supplies the sessions, live tool delivery and the thread lifecycle.</p>
        </div>
        <div className="lp-agents">
          {AGENTS.map(agent => (
            <article className="lp-agent" data-lead={agent.name === SUPERVISOR ? '' : undefined} key={agent.name}>
              <div className="lp-agent-h">
                <AgentAvatar agent={agent.name} />
                <span className="lp-agent-n">{agent.name}</span>
                <Tag>{agent.backend}</Tag>
              </div>
              <p className="lp-p">{agent.text}</p>
            </article>
          ))}
        </div>
        <div className="lp-band">
          <div className="lp-band-i">
            <Glyph name="network" />
            <div>
              <h3 className="lp-h3">Model backends</h3>
              <p className="lp-p">The supervisor runs on OpenAI's Responses API, a compatible gateway or Anthropic's Messages API. The other agents run on the Claude Agent SDK or the Codex SDK, on the host's own Claude and ChatGPT logins. An agent picks its backend with a one-line declaration.</p>
            </div>
          </div>
          <div className="lp-band-i">
            <Glyph name="bot" />
            <div>
              <h3 className="lp-h3">Remote agents</h3>
              <p className="lp-p">A session in an external system can join the catalog, mirrored as a thread: its replies and tool calls appear there, what you send reaches the session, and its questions — an approval, a sign-in — wait for you.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
