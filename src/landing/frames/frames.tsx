// The frames page: one console frame at the size of the window it is drawn
// for — frames.html?frame=home&w=1440&h=900. The build opens it in a
// headless browser once per screen of the page and color theme and
// photographs the frame (build/landing.js); a development build keeps the
// page for looking at a frame by hand (dist/landing/frames/frames.html).

import { createRoot } from 'react-dom/client';
import '../../console/styles/index.css';
import { ConsoleFrame } from '../console/ConsoleFrame.tsx';
import { DEMOS, isDemoName } from '../demo/index.ts';

const query = new URLSearchParams(window.location.search);
const name = query.get('frame') ?? 'home';
const width = Number(query.get('w') ?? 1440);
const height = Number(query.get('h') ?? 900);
const root = document.getElementById('root');

if (!root || !isDemoName(name) || !(width > 0) || !(height > 0)) {
  throw new Error(`frames: no frame "${name}" ${width}×${height} (${Object.keys(DEMOS).join(', ')})`);
}

createRoot(root).render(<ConsoleFrame demo={DEMOS[name]} width={width} height={height} />);
