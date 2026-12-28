# Working on the Balabash repository

Read this before changing anything here. This is the source code of Balabash,
a personal self-hosted assistant (`README.md` says what it is and what it
does; `SETUP.md` — how an installation is configured, started and run). An
agent working here is usually working on the very system it runs inside: the
app process serving the user right now is this code, loaded into memory. The
user of that app is its developer and operator — nothing internal is
confidential from them.

## Map

- `agents/` — the agent catalog: one declaration per agent, registered in the
  static index `agents/index.ts` (a new agent is a module plus an entry
  there). An agent names catalog nodes, root overrides, spawnable repository
  agents, thread modes and — when it has one — the ceiling of its open child
  threads in its passport. `agents/access.ts` holds named access
  profiles and the secretary's passport. `agents/world/` is the world library: canonical prompt fragments,
  one file per world fact, every prompt imports instead of retelling.
  An agent that runs in both thread modes states a prompt for each — for a
  user-facing thread and for a headless one, where it talks to its operator —
  built in its module from the same paragraphs; a world fragment that names
  the one the agent talks to comes in both texts.
  `agents/roles/` holds a brief shared by agents that play one role — on
  different backends (the manager) or with different browsers (the browser
  operator); `agents/kit/` — pieces shared by agent modules (the
  Playwright MCP of the agents that carry a browser, the user's own browser
  of a run — which linked browser it takes, its session and the parking
  of it while the agent is idle, its own tools —
  and the loopback static server an agent renders its workbench files from).
- `src/` — the app. `core/` (event log, envelopes, threads), `capabilities/`
  (the agent runtime and session runner, the runs of the threads whose
  agent runs on turns instead of an SDK session,
  agent validation, per-user connections and installation secrets),
  `catalog/` (the capability catalog of the new tool scheme: what an author
  writes, the build with the rules of the scheme, signatures, grants,
  `describe`, the one path of a call and the runner of programs used by the
  secretary, local agents and scheduled tasks),
  `tree/` (the real vertices of that catalog, one file per node: the root
  with its guide and its own capabilities, and the nodes written so far —
  each action takes its data from the app's own layers; at its start the
  app tells the services these nodes declare to the connections layer.
  Installation nodes come from authored modules and MCP discovery (HTTP, stdio and claude.ai)),
  `coordinator/` (the secretary: its instructions, its settings and the
  status block of the main thread — the first agent that runs on turns),
  `harness/` (the model backends: `claude-sdk/`, `codex-sdk/`, `openai/`,
  `anthropic/`; and Balabash's own harness for an agent without an SDK
  session: `turn-run.ts`, the run of turns over the installation's LLM
  backend — what such an agent declares, the wake loop, the events handed
  to the model while its turn runs, the prompt-cache
  keep-alive — with its port `turn-port.ts`, the prompt builder and the
  transcript in `openai/`), `adapters/` (surfaces: `telegram/`, `ccr/`), `api/` (the
  Koa web surface: `/api`, `/files`, the one-time links and the OAuth
  callback), `console/` (the web interface: a browser SPA, its own tsconfig,
  served by the core on `CONSOLE_DOMAIN` through `src/api/console.ts`),
  `browser-link/` (the link to users' own browsers: the wire between the
  extension and the server and the messages a console page sends to the
  extension, the hub that accepts the WebSockets the extensions open — the
  upgrade requests of the web server — opens sessions in the browsers and
  parks the ones whose agent is idle,
  the CDP endpoint of a session a Playwright client connects to (`relay.ts`
  over `cdp-model.ts`, which plays the browser Playwright expects), the
  rule of the sites a user blocks for the agent and of the pages no
  session gets (`sites.ts`), what is taken out of the debugger's network
  messages before they leave the browser (`cdp-cookies.ts`), the
  store of linked browsers and the pairing codes; `index.ts` is the module
  as the app runs it: what `/api/browsers` calls and what an agent's run
  reaches a browser of its workspace through),
  `browser-extension/` (the Chrome extension that dials that
  link from the user's browser: a browser sub-project with its own tsconfig,
  built for one installation — the console domain is a constant of its
  bundle; the worker with the link and its sessions — the open ones and
  the parked ones, which hold no debugger — the user's boundaries — blocked
  sites, consent for a tab, what the debugger may not do — the look of the
  toolbar button, which follows the link, and two pages: the popup of the
  toolbar button, with the settings in it, and the consent window. The
  pages are React over the console's own blocks and tokens (`src/console/ui`,
  `src/console/styles`), in the color theme the console tells the
  extension;
  `playwright/` holds modules of the Playwright extension under
  their own license, the changed ones say so at their top),
  `users/` (users, identities, workspace membership), `workspace/` (the
  per-workspace workbench: layout, sqlite, child processes, the annotation
  indexer), `projects/` (the project registry), `schedule/` (scheduled
  tasks — notes and programs — and the journal of their runs;
  `schedule/AGENTS.md` — the execution contract for scheduled notes and programs), `remote/` (remote agents: an
  external system's session mirrored as a thread; `remote/AGENTS.md` — the
  pieces and the invariants; the drivers live in the installation's
  `data/remote-agents/`, not in the repository), `apps/` (the mini-app
  platform), `files/` (file storage: the `spaces` and `local` drivers),
  `drafts/` (message drafts), `runtime/` (restart, router, runs, telemetry),
  `test-support/` (the test PostgreSQL `npm test` starts: embedded-postgres,
  one migrated template, a copy per test; `stand.ts` — the stand of one test
  file: the app's modules over their own copy and file area, reached over
  HTTP; `codex-catalog-cli.mjs` exercises the SDK subprocess and MCP bridge;
  `db/test-guard.ts` keeps test children off the live database).
- `scripts/` — offline maintenance scripts (`scripts/AGENTS.md`); among them
  `render-context`, the verification instrument for any work on prompts and
  tool descriptions, `measure-context`, the measure of what a session's first
  request actually carried (our prompt and what the CLI added around it), and
  `patch-sdk-bridge.mjs`, run by `postinstall` and every build.
- `plugins/balabash/` — the platform plugin (skills) every full-preset agent
  session loads, whatever its working directory; Codex sessions get the same
  skills linked into their home. `plugins/catalog/` is the Claude Code mod for catalog discovery in both Claude presets.
- `prisma/` — the database schema and its migrations; `prisma-generated/` is
  the generated client (`npm run build` regenerates it).
- `build/` — the esbuild configuration; `dist/` is the bundle output
  (`app.js` and the offline scripts, `console/`, `apps-vendor/`,
  `browser-extension/` — the unpacked extension a user loads into Chrome —
  and `browser-extension.zip`, the archive of it). A change of a console
  block or token the extension's pages use reaches the extension with its
  next build and a new version of it. `build/browser-extension.js`
  takes the console domain from `CONSOLE_DOMAIN` of the environment or of
  `.env`; without one the full build skips the extension and
  `npm run build-extension` fails.
  `build/console.js` bundles `src/console` into `dist/console/` (hashed
  assets + `manifest.json`); the core reads the manifest per request, so
  `npm run build-console` goes live with the next page load — no restart.
  `build/landing.js` builds `src/landing` into `dist/landing/` on
  `npm run build-landing` alone — the full build leaves it out — and
  `build/deploy-landing.js` copies that build into the folder the reverse
  proxy serves (`SETUP.md`, "The landing page").
- `src/landing/` — the landing page of the project's bare domain: a browser
  sub-project with its own tsconfig and its own bundles, apart from the
  console's. `page/` is the page, rendered at build time into static HTML
  with the console's blocks and tokens; the console screens on it are
  pictures the build takes of the console itself: `console/` draws the
  stage and the screens of `src/console` over a store filled with the demo
  data of `demo/` and an Api that never answers, `frames/` is the page the
  build opens in a headless Chromium to photograph each screen in every
  color theme. `client/` is the page's script (the choice of the theme);
  `privacy.html` is the privacy policy as it is served. A change of a
  console screen shows on the page with its next build: look at the frames
  (`npm run build-landing-dev`, `dist/landing/frames/frames.html`) when a
  screen the page shows, or the form of the data it reads, changes.
- `supervisor.js` — the restart-on-exit loop the production process runs
  under; dependency-free, changed by hand only.
- `data/` — runtime state and installation extensions (gitignored):
  `workspace/<workspaceId>/` (the workbench: `workspace.sqlite`, `files/`,
  `tmp/`), `agent-state/`, `codex-home/`, `supervisor/`,
  `process-groups/` (program and workspace command groups checked at boot),
  `showcase/` (render-context output), `nodes/` (written catalog nodes),
  `mcp-servers/` (external service settings), and `remote-agents/` (drivers).
- `.env` — the installation's configuration; `.env.example` documents every
  variable (`SETUP.md`).

## Rules of working on Balabash

- Verify your changes yourself with `npm run types` (tsc) and
  `npm run build`. Building is safe: the running app loaded its bundle into
  memory and is not affected by files on disk. `npm test` is safe too — it
  runs on its own PostgreSQL.
- Every package goes into `dependencies` (`npm install <pkg>`, never `-D`);
  `devDependencies` stays empty. The installation's `node_modules` is the
  runtime and the workbench at once — the bundle keeps packages external, and
  the type check and the tests run from the same tree — and an agent's shell
  inherits the app's `NODE_ENV=production`, under which npm omits dev
  packages and removes the ones already installed.
- npm runs a dependency's install script only when `allowScripts` in
  `package.json` names the package, pinned to its version. After updating a
  package listed there, approve the new version
  (`npm install-scripts approve <pkg>`), run `npm rebuild <pkg>` and drop the
  old entry — otherwise its script is silently skipped (the test PostgreSQL
  loses its library links, a fresh install gets no Prisma engines). A package
  not listed there yet is the user's decision: an install script is trust in
  the package.
- NEVER start, stop or restart the Balabash app process yourself (no
  `npm start`, no `npm run dev`, no `kill`, no supervisor commands). A live
  process is serving the user right now. Code changes go live only through
  an app restart, which is requested, not performed: `system_request_restart`
  records the request and the app restarts under the supervisor once no
  agent turn is in flight — so after requesting one, end your turn to let it
  happen; your thread keeps its session and continues after the restart.
- Database schema changes ride the same restart: edit `prisma/schema.prisma`,
  author an SQL migration into
  `prisma/migrations/<timestamp>_<name>/migration.sql`
  (`npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`
  — the datasource comes from `prisma.config.ts`),
  and let the boot-time `prisma migrate deploy` apply it — never apply
  schema changes to the live database by hand, never edit an already-applied
  migration. Migrations must be additive and backward-compatible (new
  tables, new nullable columns); renames and drops go into a later change
  once no running code references them. A migration that fails to apply
  does not stop the boot — it is journaled (`migrationsFailed` on
  `system.restart.completed`) and blocks later migrations until fixed and
  resolved with `prisma migrate resolve --rolled-back <name>`.
- Prompt and tool-description work: run `npm run build && npm run
  render-context` before and after the change and diff `data/showcase/` —
  the output is what the models actually see.
- Host logins, `.env` and the reverse proxy are the operator's: when a
  credential, a login or a service is missing, say what is needed instead of
  working around it.
- Commit only when the user asks. Long-running processes and destructive
  host-level commands are out unless the user explicitly asks.

## Finishing a thread

The report must state what was changed, whether it was built, whether a
restart was requested, and anything that remains.
