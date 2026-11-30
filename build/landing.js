// The landing bundle (src/landing → dist/landing): the public page of an
// installation's bare domain — a static site with its own bundles, apart
// from the console's. Nothing of the app serves it: the reverse proxy
// answers the domain's root, /privacy and /static/ from a copy of this
// folder (`npm run deploy-landing`).
//
// Layout of dist/landing:
//   index.html      the page, rendered here into static markup;
//   privacy.html    the privacy policy, as the source has it;
//   robots.txt, …   src/landing/public as is — files of the domain's root;
//   static/         everything the pages link, served at /static/, under
//                   content-addressed names: the stylesheet and the script
//                   of the page, the fonts, the pictures of the console
//                   screens (screen-<frame>-<size>-<theme>-<hash>.webp);
//                   and the console's icons under their stable names;
//   frames/         development builds only: the frames page the pictures
//                   were taken from (frames/frames.html?frame=home&w=1440&h=900).
//
// The console screens of the page are pictures of the console itself. The
// build draws each one — the screens of src/console over demo data
// (src/landing/console, src/landing/demo) — on the frames page, opens that
// page in a headless Chromium (Playwright's, the one the browser agent
// uses: `npx playwright install chromium`) and photographs it in every
// color theme. The steps:
//   1. the page (src/landing/page) is bundled for node; its first render
//      tells which screens it shows, its stylesheet is the one <head> links;
//   2. the frames page and the page's own script are bundled for the browser;
//   3. the frames are photographed;
//   4. the page is rendered again, with the pictures, into index.html.

import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const SRC_DIR = path.resolve('src', 'landing');
const OUT_DIR = path.resolve('dist', 'landing');
const STATIC_URL = '/static/';
const CONSOLE_PUBLIC = path.resolve('src', 'console', 'public');
// The console's icons the page and the console frames name.
const ICONS = ['icon-192.png', 'favicon-32.png', 'favicon-192.png', 'apple-touch-icon.png'];
// The key the console keeps the browser's color theme under (src/utils/console-themes.ts).
const THEME_STORAGE_KEY = 'balabash.theme';
// The quality of a picture (WebP): text of the interface stays clean at the
// picture's double density.
const SHOT_QUALITY = 88;
// What a frame is given to settle after its fonts are in: the feed of a
// thread finds its end, the charts are drawn.
const SETTLE_MS = 700;

const LOADERS = { '.woff2': 'file', '.woff': 'file', '.svg': 'file', '.png': 'file', '.webp': 'file' };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.map': 'application/json' };

/**
 * @param {string} NODE_ENV
 * @param {string} outdir
 * @param {string} publicPath
 * @returns {esbuild.BuildOptions}
 */
function commonOptions(NODE_ENV, outdir, publicPath) {
  return {
    bundle: true,
    outdir,
    publicPath,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    metafile: true,
    entryNames: '[name]-[hash]',
    chunkNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    loader: LOADERS,
    define: { 'process.env.NODE_ENV': JSON.stringify(NODE_ENV) },
    minify: NODE_ENV === 'production',
    logLevel: 'info',
  };
}

// The outputs of an entry point: its script and the stylesheet bundled with it, as names in `dir`.
function outputsOf(metafile, entry, dir) {
  const entryPoint = path.relative(process.cwd(), entry);
  const found = Object.entries(metafile.outputs).find(([, output]) => output.entryPoint === entryPoint);

  if (!found) {
    throw new Error(`landing build: no output for entry ${entryPoint}`);
  }

  const [js, output] = found;
  const name = file => path.relative(dir, path.resolve(file));

  return { js: name(js), css: output.cssBundle ? name(output.cssBundle) : null, file: path.resolve(js) };
}

function fontsOf(metafile, dir) {
  return Object.keys(metafile.outputs)
    .filter(file => file.endsWith('.woff2'))
    .map(file => path.relative(dir, path.resolve(file)))
    .sort();
}

const escapeAttr = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

function document({ head, markup, pageCss, fonts, loaderJs }) {
  // The variable face of the text is on the first screen: fetched with the stylesheet, not after it.
  const preloads = fonts
    .filter(font => font.startsWith('InterVariable'))
    .map(font => `<link rel="preload" href="${STATIC_URL}${font}" as="font" type="font/woff2" crossorigin>`)
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${head.title}</title>
<meta name="description" content="${escapeAttr(head.description)}">
<meta name="theme-color" content="${head.themeColor}">
<meta name="color-scheme" content="dark">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeAttr(head.title)}">
<meta property="og:description" content="${escapeAttr(head.description)}">
<link rel="icon" type="image/png" sizes="32x32" href="${STATIC_URL}favicon-32.png">
<link rel="icon" type="image/png" sizes="192x192" href="${STATIC_URL}favicon-192.png">
<link rel="apple-touch-icon" href="${STATIC_URL}apple-touch-icon.png">
<script>${head.themeBootScript}</script>
${preloads}
<link rel="stylesheet" href="${STATIC_URL}${pageCss}">
<script type="module" src="${STATIC_URL}${loaderJs}"></script>
</head>
<body>
${markup}
</body>
</html>
`;
}

function framesDocument({ head, css, js }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="theme-color" content="${head.themeColor}">
<meta name="color-scheme" content="dark">
<script>${head.themeBootScript}</script>
<link rel="stylesheet" href="${css}">
<style>html,body{height:auto}body{margin:0}#root{height:auto;width:max-content}</style>
</head>
<body>
<div id="root"></div>
<script type="module" src="${js}"></script>
</body>
</html>
`;
}

async function copyDir(src, dir) {
  await fs.mkdir(dir, { recursive: true });

  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (!entry.isFile()) {
      throw new Error(`landing build: ${src} is flat, ${entry.name} is not a file`);
    }

    await fs.copyFile(path.join(src, entry.name), path.join(dir, entry.name));
  }
}

// Serves a folder on a loopback port for the time of the photographing.
async function serve(dir) {
  const server = http.createServer(async (request, response) => {
    const file = path.join(dir, decodeURIComponent(new URL(request.url ?? '/', 'http://frames').pathname));
    const body = file.startsWith(dir) ? await fs.readFile(file).catch(() => null) : null;

    if (!body) {
      response.writeHead(404).end('Not found');

      return;
    }

    response.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

/**
 * Photographs every screen in every theme. Answers the pictures by screen
 * key and theme: WebP bytes.
 * @param {{ origin: string, screens: Array<{ name: string, width: number, height: number }>, themes: string[], density: number, screenKey: (screen: object) => string }} input
 * @returns {Promise<Map<string, Map<string, Buffer>>>}
 */
async function photograph({ origin, screens, themes, density, screenKey }) {
  // Subpixel text, as a real screen draws it: without the flags a headless
  // Chromium rounds every glyph to a whole pixel.
  const browser = await chromium.launch({ args: ['--font-render-hinting=none', '--enable-font-subpixel-positioning'] });
  const shots = new Map(screens.map(screen => [screenKey(screen), new Map()]));

  try {
    await Promise.all(
      themes.map(async theme => {
        const context = await browser.newContext();

        // The frames page reads the theme the way the console does: from the browser's storage, before the first paint.
        await context.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [THEME_STORAGE_KEY, theme]);

        for (const screen of screens) {
          const page = await context.newPage();
          const problems = [];

          page.on('pageerror', error => problems.push(error.message));
          await page.setViewportSize({ width: screen.width, height: screen.height });
          await page.goto(`${origin}/frames.html?frame=${screen.name}&w=${screen.width}&h=${screen.height}`, { waitUntil: 'load' });
          await page.waitForFunction(() => window.document.querySelector('.cf .app') !== null && window.document.fonts.status === 'loaded');
          await page.waitForTimeout(SETTLE_MS);

          if (problems.length > 0) {
            throw new Error(`landing build: the frame ${screenKey(screen)} (${theme}) failed: ${problems.join('; ')}`);
          }

          // WebP comes from the browser itself (the protocol's own encoder).
          const session = await context.newCDPSession(page);
          const { data } = await session.send('Page.captureScreenshot', {
            format: 'webp',
            quality: SHOT_QUALITY,
            // The picture's density is the clip's scale: the browser draws the frame anew at it.
            clip: { x: 0, y: 0, width: screen.width, height: screen.height, scale: density },
          });

          shots.get(screenKey(screen)).set(theme, Buffer.from(data, 'base64'));
          await page.close();
        }

        await context.close();
      }),
    );
  } finally {
    await browser.close();
  }

  return shots;
}

/**
 * `outDir` — another folder for the same layout (a second build beside the
 * one being looked at); inside the repository: the page's node bundle is
 * run from it and takes its packages from node_modules.
 * @param {string} NODE_ENV
 * @param {string} outDir
 */
export async function buildLanding(NODE_ENV, outDir = OUT_DIR) {
  const staticDir = path.join(outDir, 'static');
  const framesDir = path.join(outDir, 'frames');
  const development = NODE_ENV !== 'production';

  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(staticDir, { recursive: true });

  // 1. The page, for node: its markup, its screens and its stylesheet.
  const renderEntry = path.join(SRC_DIR, 'page', 'render.tsx');
  const page = await esbuild.build({
    ...commonOptions(NODE_ENV, staticDir, STATIC_URL),
    entryPoints: { page: renderEntry },
    platform: 'node',
    packages: 'external',
    outExtension: { '.js': '.mjs' },
  });
  const render = outputsOf(page.metafile, renderEntry, staticDir);

  if (!render.css) {
    throw new Error('landing build: the page has no stylesheet');
  }

  const { renderPage, head, screenKey, THEME_IDS, SHOT_DENSITY } = await import(pathToFileURL(render.file).href);
  const { screens } = renderPage();

  // The node bundle is the build's own tool, not a file of the site.
  await fs.rm(render.file);

  // 2. The browser's bundles: the page's script, and the frames page in a folder of its own.
  const loaderEntry = path.join(SRC_DIR, 'client', 'main.ts');
  const client = await esbuild.build({
    ...commonOptions(NODE_ENV, staticDir, STATIC_URL),
    entryPoints: { loader: loaderEntry },
    platform: 'browser',
    sourcemap: development,
  });
  const loader = outputsOf(client.metafile, loaderEntry, staticDir);

  const framesEntry = path.join(SRC_DIR, 'frames', 'frames.tsx');
  const framesBuild = await esbuild.build({
    ...commonOptions(NODE_ENV, framesDir, './'),
    entryPoints: { frames: framesEntry },
    platform: 'browser',
    splitting: true,
    sourcemap: development,
  });
  const frames = outputsOf(framesBuild.metafile, framesEntry, framesDir);

  await fs.writeFile(path.join(framesDir, 'frames.html'), framesDocument({ head, css: `./${frames.css}`, js: `./${frames.js}` }));

  // The console asks for its icon at /static/icon-192.png — on the frames page too.
  await fs.mkdir(path.join(framesDir, 'static'), { recursive: true });
  await fs.copyFile(path.join(CONSOLE_PUBLIC, 'icon-192.png'), path.join(framesDir, 'static', 'icon-192.png'));

  // 3. The pictures.
  const server = await serve(framesDir);
  let taken;

  try {
    taken = await photograph({ origin: server.origin, screens, themes: THEME_IDS, density: SHOT_DENSITY, screenKey });
  } finally {
    await server.close();
  }

  const shots = {};

  for (const [key, byTheme] of taken) {
    shots[key] = {};

    for (const [theme, bytes] of byTheme) {
      const name = `screen-${key}-${theme}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8).toUpperCase()}.webp`;

      await fs.writeFile(path.join(staticDir, name), bytes);
      shots[key][theme] = `${STATIC_URL}${name}`;
    }
  }

  console.log(`landing build: ${screens.length} screens × ${THEME_IDS.length} themes photographed`);

  if (!development) {
    await fs.rm(framesDir, { recursive: true, force: true });
  }

  // 4. The page with its pictures.
  await fs.writeFile(
    path.join(outDir, 'index.html'),
    document({ head, markup: renderPage(shots).markup, pageCss: render.css, fonts: fontsOf(page.metafile, staticDir), loaderJs: loader.js }),
  );

  await fs.copyFile(path.join(SRC_DIR, 'privacy.html'), path.join(outDir, 'privacy.html'));
  await copyDir(path.join(SRC_DIR, 'public'), outDir);

  for (const icon of ICONS) {
    await fs.copyFile(path.join(CONSOLE_PUBLIC, icon), path.join(staticDir, icon));
  }
}
