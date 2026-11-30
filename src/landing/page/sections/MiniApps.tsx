// Mini-apps: what an app is, how it reaches the data and who sees it,
// beside the Apps screen of the console.

import { Code } from '../../../console/ui/atoms/atoms.tsx';
import { Shot } from '../blocks.tsx';
import { Points } from './Points.tsx';
import type { Point } from './Points.tsx';

const POINTS: Point[] = [
  {
    icon: 'folder-code',
    title: 'Format',
    text: (
      <>
        A workspace folder with a <Code>balabash-app.json</Code> manifest and <Code>.tsx</Code> sources. No npm, no build step — the platform runs it in the browser at its own address.
      </>
    ),
  },
  {
    icon: 'database',
    title: 'Data access',
    text: 'The manifest declares SQL endpoints; through them the app reads and writes the workspace SQLite — the same database the agents fill.',
  },
  {
    icon: 'globe',
    title: 'Access and publishing',
    text: (
      <>
        Owner pages stay behind the console sign-in. Publish an app and it is public at its own slug on the apps domain — here, <Code>{'balabash.app/<slug>'}</Code>.
      </>
    ),
  },
];

export function MiniApps() {
  return (
    <section className="lp-sec" id="mini-apps">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Mini-apps</span>
          <h2 className="lp-h2">Small web apps over the workspace database</h2>
          <p className="lp-lead">Agents build small interactive tools — trackers, dashboards, checklists — as mini-apps that Balabash serves itself.</p>
        </div>
        <div className="lp-feat">
          <Points points={POINTS} />
          <Shot className="lp-fig" name="apps" width={1440} height={720} label="Apps in the console: five mini-apps with their owner links and public balabash.app addresses" />
        </div>
      </div>
    </section>
  );
}
