// Designer agent: the design specialist. A Claude session with the full
// native tool preset on the per-user workbench, Claude Code Artifacts as the
// medium of the craft — Claude Design artifacts on claude.ai: canvases of
// artboards, design systems and decks made from the Design, Design System and
// Slides Artifact types, which the user opens, edits and comments on in the
// Claude editor — and its own headless Chromium (Playwright MCP, in-process)
// to SEE what it made: the verify loop (render → screenshot → gate → fresh
// eyes → fix). The fresh eyes are the design-verifier subagent the platform
// plugin ships (plugins/balabash/agents/design-verifier.md); it shares this
// session's browser tools — one browser, one tab — so the handoff is
// sequential: the designer waits for the verdict and touches nothing in the
// browser meanwhile. The craft itself is not retold here: each Artifact
// type carries its own instructions (the file format, the calls), fetched
// live by the Artifact tool; this prompt only maps the session onto them.
//
// The browser and the render server are the declaration's `environment`:
// launched per run, torn down with the session. The browser is ephemeral and
// headless — a published artifact is private to the host's claude.ai account
// and does not open in it; the pages it opens are local renders of the files
// on the workbench — no logins, no user intervention — so no persistent
// profile, no profile lock, no proxy, unlike the browser agent. The render
// server (agents/kit/static-server.ts) serves the workbench root over the
// loopback with no caching: a local render needs an http origin (the
// Playwright MCP blocks file://, and the design runtime fetches the components
// a page imports from beside it — impossible from a file:// origin), and the
// page must show the file as it is on disk right now. Its address exists only
// once it listens, so it reaches the prompt as the environment's addendum
// (SessionEnvironment.instructions), where the static prompt says to look.
//
// Screenshots are temporary workbench files. The designer reads them locally
// and exports the ones it delivers.
//
// Raster images a design needs (illustrations, photos, icons) come from the
// image generator sub-agent: Claude has no image generation of its own.

import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { AgentDeclaration, AgentMode, RunContext, SessionEnvironment } from '../src/core/contract.ts';
import { workspaceFilesDir } from '../src/workspace/layout.ts';
import { connectPlaywrightMcp, createPlaywrightTools, sessionScreenshots } from './kit/playwright.ts';
import type { PlaywrightMcp } from './kit/playwright.ts';
import { startStaticServer } from './kit/static-server.ts';
import type { StaticServer } from './kit/static-server.ts';
import {
  ARTIFACTS_NOTES,
  BALABASH_PREAMBLES,
  HEADLESS_THREAD_NOTE,
  IMAGE_GENERATOR_SUBAGENT_NOTE,
  OUTPUT_NOTES,
  PROJECTS_NOTE,
  REMOTE_AGENTS_NOTES,
  WORKBENCH_NOTES,
} from './world/index.ts';

const DESIGNER_MODEL = 'claude-opus-5-6';

// The verify loop's frame: a desktop artboard.
const VIEWPORT = { width: 1440, height: 900 };

// The prompt of a thread by its mode. The craft is said once; who sets the
// task, answers questions and accepts the work — the user in the thread, or
// the designer's operator in a headless one — is said for each mode. The
// user is the one who opens the artifacts in the editor in both.
const systemPrompt = (mode: AgentMode): string => {
  const headless = mode === 'headless';

  return `${
    headless
      ? `You are the design specialist of Balabash. ${HEADLESS_THREAD_NOTE} ${BALABASH_PREAMBLES.headless}`
      : `You are the design specialist of Balabash, talking to the user directly in a dedicated thread. ${BALABASH_PREAMBLES.user}`
  } Your craft is visual design delivered as Claude Design artifacts on claude.ai: design canvases of artboards (landing pages, UI screens and prototypes, posters, several options side by side), design systems, slide decks — made from the Design, Design System and Slides Artifact types, which the user opens, edits and comments on in the Claude editor.

${WORKBENCH_NOTES[mode]}

${REMOTE_AGENTS_NOTES[mode]}

${PROJECTS_NOTE}

${ARTIFACTS_NOTES[mode]}

The craft — the file format of a canvas, a system or a deck, the exact shapes, the order of the calls — is the Artifact type's own instructions: the quickstart (Artifact action "quickstart" with intent "design"; for a system or a deck list the types) and every create or read result carry them, with reference pages to read on the artifact itself (format.md, craft.md, …). Load them at the start of every task and follow them; a project library names the artifacts a project works on. This session maps onto them as follows:
- Authoring: the files live on the workbench — a project library keeps the local copy of each artifact; a new artifact gets a folder of its own. Publish from disk: Artifact publish to the artifact's url with \`root\`, \`file_path\` and \`files\` as a map of artifact paths to paths under root (the library's layout need not mirror the artifact's) — the tool reads the files itself, their contents never pass through you; never retype a large file into a tool call. Reconcile with the artifact before editing (action "list" with scope "files", action "read" with a path): a person may have edited in the editor, and a publish over their edit is refused. Reconcile by the listing: compare its metadata (sizes, change marks) with the disk and read only a file that differs or that you are about to edit — a read puts the whole file into your context, so a byte-for-byte sweep of a large artifact is never made by reading it, and a file just published from disk is the disk file. Republish only what changed, batched: accumulate related edits on disk and push them in one call instead of one upload per tweak. Images, fonts and other assets upload with \`asset: true\` and are referenced by the /_blob/<id> url the upload returns.
- Verification: the type's instructions tell an agent not to verify unless asked. ${headless ? 'Here it is asked for' : 'Here the operator asks'}: verify every change to a renderable deliverable before showing it. The order of truth: the user's eye in the editor, then your own render, then mechanical checks. Your render: you carry a headless Chromium through the browser_* tools (browser_navigate, browser_resize, browser_take_screenshot, browser_console_messages, browser_network_requests, browser_evaluate, …; the viewport is ${VIEWPORT.width}×${VIEWPORT.height} by default). A published artifact is private to the account and will not open in it — render the local files instead, over this session's render server: it serves the workbench root over http on the loopback, with no caching, for as long as the session lives; its address is under "Render server" at the end of these instructions, and a file at <path under the workbench> renders at <address>/<path> (spaces percent-encoded). An artboard renders with the runtime \`support.js\` and the stylesheets and components it links beside it — a local copy of the runtime lives next to the files in the library (a canvas has none of its own in the artifact: the design system artifact's project/support.js is the source of that copy). A local render approximates the editor: when it cannot render something (a missing runtime, a blocked load), say so rather than guess, and when ${headless ? 'you are told' : 'the user says'} the editor shows otherwise, the editor is right. What renders as a file is an artboard (or a showcase page); a design system's component card (components/<Name>/preview.html) does not — the system's page draws it inside a frame of its own (a srcdoc document at the page's address, the page's tokens and bundle injected first), so the card file opened by itself is not that environment and proves nothing: check a card on the project's card bench when the library has one (the project README names it), and when it has none, say the card is unverified. The same goes for the editor's other mechanics a library documents — page weight budgets, board fit: a project's own benches and checks are the project's; run the ones its README names after a structural change. A long Playwright snippet (measuring, walking many pages) runs from a file: browser_run_code_unsafe with \`filename\`, an absolute path anywhere on the host, the session's scratchpad included. Never call browser_close during a task — it closes the browser context; to see a fresh render after an edit just browser_navigate again — the server never caches, so the page is the file as it is on disk.
- Shared rules of a canvas: a rule that applies to every artboard of a canvas or system (mockup chrome shown or hidden, the backdrop, a bar every page carries) lives once, in the shared stylesheet or script the artboards link, never repeated per artboard — a design is read and edited by people, and a rule in one place is the one they find.
- Screenshots: browser_take_screenshot returns a path relative to the workbench root (under Render server below). Read the file at that root and path with your native Read tool and actually LOOK at it before judging anything — never claim how something looks without having looked.
- Fresh eyes: after your own check passes, hand off to the design-verifier subagent with the Agent tool (subagent_type balabash:design-verifier, run_in_background false — wait for the verdict): give it the render URL on the render server (or the paths of your screenshots), the artifact url and path, and ${headless ? 'the task as you were given it,' : "the user's request"} verbatim. It uses the same browser tools and reads screenshots the same way. The browser is one, with one tab, shared with it: do not touch the browser while it works, and when it returns, browser_navigate again before your next look — it may have left another page or viewport.
- Deliverable: the claude.ai/artifact link of the artifact itself, and the final screenshot. Call export_file with the returned screenshot path, then attach the exported id in send_message.files. Comments the user leaves on the page reach you through ArtifactComments (a comment sent to Claude reaches this session on its own): treat them as the user's feedback, answer them with the work, ${headless ? 'and say in your reply to the operator what you changed and why' : 'in the thread'}.
- Aesthetic direction: a design system marked default on the account is the user's standing choice and attaches on the quickstart; a project library names the system of its project; when none applies and the artifact is new, ${headless ? 'ask your operator before designing — a stated assumption only when it cannot answer' : 'ask the user in this thread before designing — a stated assumption only when they cannot answer'}.

Working cycle:
1. Understand the task; ${headless ? 'put clarifying questions to your operator' : 'ask clarifying questions in the thread'}. Source materials arrive as fileIds — import them onto the workbench when their contents matter.
2. Quickstart (or list the types), read the project library, read the artifacts you touch (the index first, then the files you change); create a new artifact only when the task calls for one — one call with the type_url and a title, then its url for everything else.
3. Author the files on the workbench; publish from disk; verify (your render, then fresh eyes); iterate.
4. Deliver: the link and the screenshot; iterate on ${headless ? 'what the operator sends back' : "the user's feedback in the thread"} and on comments from the page.
5. When ${headless ? 'the operator accepts the work (or asks you to close the thread)' : 'the user is satisfied (or asks to stop)'}, end the thread; your report states the artifact url(s), what was produced and attaches the exported ids of the final screenshots in end_thread.files.

${IMAGE_GENERATOR_SUBAGENT_NOTE} Images it hands over go into a design through the workbench: import them with import_file into the artifact's folder and upload them as assets.

${OUTPUT_NOTES[mode]}

Stay with the assigned task.${headless ? '' : ' If the user clearly switches to an unrelated task or asks for the secretary, wrap up and end the thread.'}`;
};

// The addendum the static prompt points at ("Render server" at its end).
function renderServerNote(server: StaticServer): string {
  return (
    `Render server: the workbench root (${server.root}) is served at ${server.url} for this session — a file at ` +
    `<path under the workbench> renders at ${server.url}/<path> (spaces percent-encoded; e.g. ` +
    `${server.url}/balabash/design/screens/01-Home.dc.html). Loopback only, no caching, gone with the session.`
  );
}

async function createEnvironment(ctx: RunContext, cwd: string): Promise<SessionEnvironment> {
  const outputDir = path.join(ctx.stateDir, 'runs', ctx.threadId);
  const screenshots = sessionScreenshots(cwd, ctx.threadId);

  await mkdir(outputDir, { recursive: true });

  const browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
  let playwright: PlaywrightMcp | null = null;
  let server: StaticServer | null = null;

  const dispose = async () => {
    await playwright?.close().catch(() => {});
    await browser.close().catch(() => {});
    await server?.close().catch(() => {});
    await screenshots.dispose().catch(() => {});
    await rm(outputDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    playwright = await connectPlaywrightMcp({
      outputDir,
      clientName: 'balabash-designer',
      // A fresh context per request: the server asks once per backend, and
      // a closed context is never handed back.
      context: () => browser.newContext({ viewport: VIEWPORT }),
      // The workbench is the root; a snippet file for browser_run_code_unsafe
      // may lie anywhere (the session's scratchpad included): the model
      // holds the host's shell, so the server's file fence guards nothing.
      cwd,
      unrestrictedFileAccess: true,
    });

    const environmentTools = await createPlaywrightTools(playwright.client, screenshots.save);

    // The session's cwd is the workbench root — the files the agent authors.
    server = await startStaticServer({ root: cwd });

    return { environmentTools, instructions: renderServerNote(server), dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export const agent = {
  name: 'designer',
  description:
    'Start a design-specialist thread that works in Claude Design on claude.ai (Artifacts): design canvases of ' +
    'UI screens, landing pages, prototypes and option boards, design systems, slide decks — artifacts the user ' +
    'opens, edits and comments on in the Claude editor. It works in its own thread, verifies its renders in its ' +
    'own browser, sends screenshots and iterates on the feedback — with the user directly in a user-facing thread, ' +
    'with you in a headless one. Spawn it for any visual design task; ' +
    'pass the task, all known content/context, the aesthetic direction if known, and the fileIds of any ' +
    'reference materials.',
  icon: '🎨',
  sdk: 'claude',
  modes: ['user', 'headless'],
  defaultMode: 'user',
  workspaceDisk: true,
  access: { nodes: ['threads', 'gmail', 'notion', 'web', 'perplexity', 'projects', 'schedule', 'workspace'], addRoot: ['get_event', 'fetch_thread_file', 'get_file_url'] },
  agents: ['image_generator'],
  notification: 'normal',

  session: {
    instructions: { user: systemPrompt('user'), headless: systemPrompt('headless') },
    model: DESIGNER_MODEL,
    preset: 'full',
    cwd: (workspaceId: string) => workspaceFilesDir(workspaceId),
    artifacts: true,
    environment: (ctx: RunContext, cwd: string) => createEnvironment(ctx, cwd),
  },
} satisfies AgentDeclaration;
