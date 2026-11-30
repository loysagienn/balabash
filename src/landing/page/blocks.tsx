// What the sections of the page share. The page is drawn with the
// console's own blocks (src/console/ui): a block whose component fits a
// static page is used as it is (Btn as a link, Icon, Avatar, the atoms); a
// block the page needs with something its component does not take is the
// block's markup — the same classes over the block's own stylesheet — and
// lives here:
//   Glyph        the .ic block with the icons of the page the console's
//                registry (ui/Icon/icons.ts) does not have;
//   AgentAvatar  the .av block of an agent — the supervisor of the page is
//                the catalog's coordinator under another name;
//   GithubMark   the mark of GitHub, which is not a Lucide icon.
// Shot is the frame of a console screen on the page.

import {
  ArrowDown,
  Code as CodeGlyph,
  Fingerprint,
  FolderCode,
  GitBranch,
  MessageSquareText,
  Network,
  ScrollText,
  Smartphone,
} from 'lucide-react';
import { AGENT_AVATARS } from '../../console/ui/Avatar/agents.ts';
import { Avatar } from '../../console/ui/Avatar/Avatar.tsx';
import { Icon } from '../../console/ui/Icon/Icon.tsx';
import type { IconName } from '../../console/ui/Icon/Icon.tsx';
import type { DemoName } from '../demo/index.ts';
import { Screen } from './Screen.tsx';

export const REPOSITORY = 'https://github.com/loysagienn/balabash';

// The service's icon: the build publishes the console's icons under their
// stable names (build/landing.js).
export const ICON_URL = '/static/icon-192.png';

const PAGE_ICONS = {
  'arrow-down': ArrowDown,
  code: CodeGlyph,
  fingerprint: Fingerprint,
  'folder-code': FolderCode,
  'git-branch': GitBranch,
  'message-square-text': MessageSquareText,
  network: Network,
  'scroll-text': ScrollText,
  smartphone: Smartphone,
} as const;

type PageIconName = keyof typeof PAGE_ICONS;

export type GlyphName = IconName | PageIconName;

function isPageIcon(name: GlyphName): name is PageIconName {
  return Object.hasOwn(PAGE_ICONS, name);
}

export function Glyph({ name }: { name: GlyphName }) {
  if (isPageIcon(name)) {
    const Component = PAGE_ICONS[name];

    return <Component className="ic" aria-hidden focusable="false" />;
  }

  return <Icon name={name} />;
}

// The name the page gives the agent of the main thread.
export const SUPERVISOR = 'supervisor';

const [, SUPERVISOR_ID] = AGENT_AVATARS.coordinator;

export function AgentAvatar({ agent }: { agent: string }) {
  if (agent === SUPERVISOR) {
    return (
      <span className="av" data-id={SUPERVISOR_ID}>
        S
      </span>
    );
  }

  return <Avatar agent={agent} />;
}

export function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

type ShotProps = {
  name: DemoName;
  // The window the console is drawn for, in CSS pixels.
  width: number;
  height: number;
  // What the screen shows, for a reader who does not see it.
  label: string;
  className?: string;
  // The line under the frame.
  caption?: string;
};

// A console screen in its frame: the frame is the figure's — the border, the
// rounding, the surface color under a picture not loaded yet — and the
// screen fills it. With a caption the figure is the frame and the line under it.
export function Shot({ name, width, height, label, className, caption }: ShotProps) {
  const screen = <Screen name={name} width={width} height={height} label={label} />;

  if (caption) {
    return (
      <figure className="lp-fig">
        <div className="lp-shot">{screen}</div>
        <figcaption className="lp-cap-t">{caption}</figcaption>
      </figure>
    );
  }

  return <figure className={className ? `lp-shot ${className}` : 'lp-shot'}>{screen}</figure>;
}
