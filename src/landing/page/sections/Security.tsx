// Security: the four parts of the security model, and under them the
// stack the system is built with.

import { Code } from '../../../console/ui/atoms/atoms.tsx';
import { Glyph } from '../blocks.tsx';
import type { GlyphName } from '../blocks.tsx';

const PARTS: Array<{ icon: GlyphName; title: string; text: string }> = [
  {
    icon: 'key-round',
    title: 'Credentials',
    text: 'API keys and OAuth secrets go from a one-time web form straight to the database. The chat, the model and the log never see them; OAuth tokens live in one table.',
  },
  {
    icon: 'shield',
    title: 'Workspace isolation',
    text: "Another workspace's file or thread id reads the same as a missing one. The caller's identity comes from the platform, never from model-visible arguments.",
  },
  {
    icon: 'fingerprint',
    title: 'Permissions',
    text: "Each agent's passport lists the catalog branches it may open — connection management and restart included — and the agents it may start.",
  },
  {
    icon: 'scroll-text',
    title: 'Audit log',
    text: 'Every tool call of every model loop is journaled: started, completed with the verbatim result, or failed. An expired token opens an auth thread on its own.',
  },
];

const STACK = ['TypeScript', 'Node.js 24', 'PostgreSQL 16', 'Prisma', 'Koa', 'React', 'Redux', 'grammY', 'MCP', 'Claude Agent SDK', 'Codex SDK', 'Playwright', 'esbuild'];

export function Security() {
  return (
    <section className="lp-sec" id="security">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Security</span>
          <h2 className="lp-h2">Security model</h2>
          <p className="lp-lead">How credentials, workspace boundaries and agent permissions are handled.</p>
        </div>
        <div className="lp-sec4">
          {PARTS.map(part => (
            <div className="lp-sec4-i" key={part.title}>
              <Glyph name={part.icon} />
              <h3 className="lp-h3">{part.title}</h3>
              <p className="lp-p">{part.text}</p>
            </div>
          ))}
        </div>
        <div className="lp-stack">
          <span className="lp-stack-l">Built with</span>
          {STACK.map(name => (
            <Code key={name}>{name}</Code>
          ))}
        </div>
      </div>
    </section>
  );
}
