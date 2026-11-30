// `npm run build-landing` (production) and `npm run build-landing-dev`
// (development: source maps, and the frames page is kept). Apart from the full build
// on purpose: the landing is the page of one installation's bare domain, an
// installation without one never builds it (build/landing.js).

// `-- --out <folder>` builds into another folder of the repository instead
// of dist/landing.

import path from 'node:path';
import { buildLanding } from './landing.js';

const out = process.argv.indexOf('--out');

await buildLanding(process.env.NODE_ENV || 'production', out === -1 ? undefined : path.resolve(process.argv[out + 1]));
