// Capabilities: the six groups of tools behind every agent.

import type { ReactNode } from 'react';
import { Code } from '../../../console/ui/atoms/atoms.tsx';
import { Glyph } from '../blocks.tsx';
import type { GlyphName } from '../blocks.tsx';

const CAPABILITIES: Array<{ icon: GlyphName; title: string; text: ReactNode }> = [
  {
    icon: 'plug',
    title: 'Integrations',
    text: 'Gmail, Google Drive, Notion and Perplexity out of the box, on per-user OAuth. Installation MCP servers and claude.ai connectors join the same catalog.',
  },
  {
    icon: 'globe',
    title: 'Real browsers',
    text: 'A persistent Chromium profile per user for anything without an API — and your own Chrome, through the extension you link in the console.',
  },
  {
    icon: 'database',
    title: 'A data workbench',
    text: 'A private SQLite database, a file area and a script runner per workspace. Bulk data moves disk to disk; the model sees short summaries.',
  },
  {
    icon: 'folder',
    title: 'Projects',
    text: (
      <>
        Long-lived work contexts: a folder with <Code>AGENTS.md</Code> as the entry point, an inbox for new facts and a journal the gardener keeps.
      </>
    ),
  },
  {
    icon: 'hard-drive',
    title: 'Files',
    text: 'One storage behind an S3-compatible or local-disk driver. Files cross every boundary as ids; a background indexer describes each one.',
  },
  {
    icon: 'git-branch',
    title: 'Self-extension',
    text: (
      <>
        The engineer changes Balabash's own code and requests a restart. A watchdog process (<Code>supervisor.js</Code>) waits for a safe window and rolls back a bundle that crash-loops.
      </>
    ),
  },
];

export function Capabilities() {
  return (
    <section className="lp-sec" id="capabilities">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Capabilities</span>
          <h2 className="lp-h2">Tools and integrations</h2>
          <p className="lp-lead">One capability catalog behind every agent, opened through MCP or the model's own API — each agent gets only the branches its declaration grants.</p>
        </div>
        <div className="lp-caps">
          {CAPABILITIES.map(capability => (
            <div className="lp-cap" key={capability.title}>
              <Glyph name={capability.icon} />
              <h3 className="lp-h3">{capability.title}</h3>
              <p className="lp-p">{capability.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
