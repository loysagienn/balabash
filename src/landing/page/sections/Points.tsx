// A column of points beside a visual (Mini-apps, Schedule): an icon, a
// heading and a paragraph each.

import type { ReactNode } from 'react';
import { Glyph } from '../blocks.tsx';
import type { GlyphName } from '../blocks.tsx';

export type Point = { icon: GlyphName; title: string; text: ReactNode };

export function Points({ points }: { points: Point[] }) {
  return (
    <div className="lp-points">
      {points.map(point => (
        <div className="lp-point" key={point.title}>
          <Glyph name={point.icon} />
          <div>
            <h3 className="lp-h3">{point.title}</h3>
            <p className="lp-p">{point.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
