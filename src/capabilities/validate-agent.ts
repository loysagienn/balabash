import path from 'node:path';
import { accessProfiles } from '../../agents/access.ts';
import type { AgentDeclaration, RemoteAgentDeclaration } from '../core/contract.ts';
import { RESERVED_AGENT_NAMES } from '../core/agent-names.ts';
import { RESERVED_DOMAINS } from '../core/envelope.ts';

const AGENT_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
const NOTIFICATION_LEVELS = new Set(['silent', 'normal', 'urgent']);

const ALLOWED_KEYS = new Set([
  'name',
  'description',
  'icon',
  'sdk',
  'access',
  'workspaceDisk',
  'agents',
  'maxOpenChildren',
  'modes',
  'defaultMode',
  'notification',
  'resumable',
  'session',
  'turns',
]);

const TURNS_KEYS = new Set(['instructions', 'charter', 'model', 'fallbackModel', 'effort', 'transcript', 'limits', 'keepaliveWindowMs', 'status']);

const SESSION_KEYS = new Set([
  'instructions',
  'initialMessage',
  'model',
  'effort',
  'preset',
  'cwd',
  'artifacts',
  'imageGeneration',
  'environment',
]);
const SESSION_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const SESSION_PRESETS = new Set(['bridge-only', 'full']);

export function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNameList(value: unknown): boolean {
  return Array.isArray(value) && value.every(name => typeof name === 'string' && AGENT_NAME_PATTERN.test(name)) &&
    new Set(value).size === value.length;
}

function checkModes(candidate: Record<string, unknown>, filename: string): void {
  const { modes, defaultMode } = candidate;
  if (!Array.isArray(modes) || !modes.every(mode => mode === 'user' || mode === 'headless') ||
      new Set(modes).size !== modes.length || !modes.includes(defaultMode)) {
    throw new Error(`${filename} modes must list supported modes (user, headless) and include defaultMode`);
  }
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

// The turns of an agent that runs on turns (TurnAgentSpec). A setting
// declared as a getter comes from the installation's configuration, which
// checks it when it is read (src/config): it is not read here — the load of
// the catalog does not depend on the environment — so only what the
// declaration states itself is checked.
function checkTurns(declared: unknown, filename: string): void {
  if (!isObject(declared)) {
    throw new Error(`${filename} agent.turns must be an object`);
  }

  const unknownKeys = Object.keys(declared).filter(key => !TURNS_KEYS.has(key));

  if (unknownKeys.length) {
    throw new Error(`${filename} agent.turns has unknown keys: ${unknownKeys.join(', ')}`);
  }

  const missing = [...TURNS_KEYS].filter(key => !(key in declared));

  if (missing.length) {
    throw new Error(`${filename} agent.turns lacks: ${missing.join(', ')}`);
  }

  const stated = (key: string): boolean => Object.getOwnPropertyDescriptor(declared, key)?.get === undefined;
  // The stated values; a getter's place reads as a value that passes.
  const turns: Record<string, unknown> = {
    instructions: () => '',
    status: () => '',
    charter: false,
    model: 'configured',
    fallbackModel: null,
    effort: 'high',
    transcript: { charLimit: 1, maxTotalChars: 1, historyLimit: 1 },
    limits: { maxIterations: 1, maxOutputTokens: 1 },
    keepaliveWindowMs: 0,
    ...Object.fromEntries([...TURNS_KEYS].filter(stated).map(key => [key, declared[key]])),
  };

  if (typeof turns.instructions !== 'function' || typeof turns.status !== 'function') {
    throw new Error(`${filename} agent.turns.instructions and agent.turns.status must be functions`);
  }

  if (typeof turns.charter !== 'boolean') {
    throw new Error(`${filename} agent.turns.charter must be a boolean`);
  }

  if (typeof turns.model !== 'string' || !turns.model.trim()) {
    throw new Error(`${filename} agent.turns.model must be a non-empty string`);
  }

  if (turns.fallbackModel !== null && (typeof turns.fallbackModel !== 'string' || !turns.fallbackModel.trim())) {
    throw new Error(`${filename} agent.turns.fallbackModel must be a non-empty string or null`);
  }

  if (!SESSION_EFFORTS.has(turns.effort as string)) {
    throw new Error(`${filename} agent.turns.effort must be one of low, medium, high, xhigh, max`);
  }

  const { transcript, limits } = turns;

  if (!isObject(transcript) || !['charLimit', 'maxTotalChars', 'historyLimit'].every(key => isPositiveInteger(transcript[key]))) {
    throw new Error(`${filename} agent.turns.transcript must give charLimit, maxTotalChars and historyLimit as positive integers`);
  }

  if (!isObject(limits) || !['maxIterations', 'maxOutputTokens'].every(key => isPositiveInteger(limits[key]))) {
    throw new Error(`${filename} agent.turns.limits must give maxIterations and maxOutputTokens as positive integers`);
  }

  if (typeof turns.keepaliveWindowMs !== 'number' || !Number.isFinite(turns.keepaliveWindowMs) || turns.keepaliveWindowMs < 0) {
    throw new Error(`${filename} agent.turns.keepaliveWindowMs must be a non-negative number`);
  }
}

export function validateAgent(module: Record<string, unknown>, filename: string): AgentDeclaration {
  const exports = Object.keys(module);

  if (exports.length !== 1 || exports[0] !== 'agent') {
    throw new Error(`${filename} must export only "agent"`);
  }

  const candidate = module.agent;

  if (!isObject(candidate)) {
    throw new Error(`${filename} export "agent" must be an object`);
  }

  const unknownKeys = Object.keys(candidate).filter(key => !ALLOWED_KEYS.has(key));

  if (unknownKeys.length) {
    throw new Error(`${filename} agent has unknown keys: ${unknownKeys.join(', ')}`);
  }

  if (typeof candidate.name !== 'string' || !AGENT_NAME_PATTERN.test(candidate.name)) {
    throw new Error(`${filename} agent.name must match ${AGENT_NAME_PATTERN}`);
  }

  const expectedName = path.basename(filename, '.ts');

  if (candidate.name !== expectedName) {
    throw new Error(`${filename} agent.name must equal filename "${expectedName}"`);
  }

  // The agent name doubles as its domain-event prefix, so it must not collide
  // with the canonical vocabulary.
  if (RESERVED_DOMAINS.has(candidate.name) || RESERVED_AGENT_NAMES.has(candidate.name)) {
    throw new Error(`${filename} agent.name "${candidate.name}" is reserved`);
  }

  if (typeof candidate.description !== 'string' || !candidate.description.trim()) {
    throw new Error(`${filename} agent.description must be a non-empty string`);
  }

  if (candidate.icon !== undefined && (typeof candidate.icon !== 'string' || !candidate.icon.trim())) {
    throw new Error(`${filename} agent.icon must be a non-empty string when present`);
  }

  if (candidate.sdk !== 'claude' && candidate.sdk !== 'codex' && candidate.sdk !== 'llm') {
    throw new Error(`${filename} agent.sdk must be one of claude, codex, llm`);
  }

  checkModes(candidate, filename);

  if (candidate.workspaceDisk !== undefined && typeof candidate.workspaceDisk !== 'boolean') {
    throw new Error(`${filename} agent.workspaceDisk must be a boolean when present`);
  }

  const access = candidate.access;
  if (!isObject(access) || Object.keys(access).some(key => !['profile', 'nodes', 'addRoot', 'removeRoot'].includes(key))) {
    throw new Error(`${filename} agent.access must declare a catalog grant`);
  }
  if (access.profile !== undefined && (typeof access.profile !== 'string' || !Object.hasOwn(accessProfiles, access.profile))) {
    throw new Error(`${filename} unknown access profile "${access.profile}"`);
  }
  for (const key of ['nodes', 'addRoot', 'removeRoot']) {
    if (access[key] !== undefined && !isNameList(access[key])) {
      throw new Error(`${filename} access.${key} must list unique catalog names`);
    }
  }

  if (candidate.agents !== undefined && !isNameList(candidate.agents)) {
    throw new Error(`${filename} agent.agents must list unique repository agent names`);
  }

  if (candidate.maxOpenChildren !== undefined && !(Number.isInteger(candidate.maxOpenChildren) && (candidate.maxOpenChildren as number) > 0)) {
    throw new Error(`${filename} agent.maxOpenChildren must be a positive integer when present`);
  }

  if (candidate.notification !== undefined && !NOTIFICATION_LEVELS.has(candidate.notification as string)) {
    throw new Error(`${filename} agent.notification must be one of silent, normal, urgent`);
  }

  if (candidate.resumable !== undefined && typeof candidate.resumable !== 'boolean') {
    throw new Error(`${filename} agent.resumable must be a boolean when present`);
  }

  // The charter of a thread is written by the agent whose instructions
  // carry it: the grant of `set_charter` and `turns.charter` go together.
  const writesCharter = Array.isArray(access.addRoot) && access.addRoot.includes('set_charter');
  const charterMismatch = `${filename} set_charter in agent.access.addRoot and agent.turns.charter go together: the agent that holds a charter is the one that writes it`;

  // An agent that runs on turns declares `turns` and no session.
  if (candidate.sdk === 'llm') {
    if (candidate.session !== undefined || candidate.resumable !== undefined) {
      throw new Error(`${filename} an agent that runs on turns (sdk llm) declares turns, not session or resumable`);
    }

    checkTurns(candidate.turns, filename);

    if (((candidate.turns as Record<string, unknown>).charter === true) !== writesCharter) {
      throw new Error(charterMismatch);
    }

    return candidate as unknown as AgentDeclaration;
  }

  if (candidate.turns !== undefined) {
    throw new Error(`${filename} agent.turns belongs to an agent that runs on turns (sdk llm)`);
  }

  if (writesCharter) {
    throw new Error(charterMismatch);
  }

  const session = candidate.session;

  if (!isObject(session)) {
    throw new Error(`${filename} agent.session must be an object`);
  }

  const unknownSessionKeys = Object.keys(session).filter(key => !SESSION_KEYS.has(key));

  if (unknownSessionKeys.length) {
    throw new Error(`${filename} agent.session has unknown keys: ${unknownSessionKeys.join(', ')}`);
  }

  // One text for an agent of one mode; an agent of both modes states a text
  // for each — a thread's session reads the one written for its mode.
  const { instructions } = session;
  const text = (value: unknown): boolean => typeof value === 'string' && Boolean(value.trim());
  const bothModes = (candidate.modes as unknown[]).length > 1;

  if (bothModes) {
    if (!isObject(instructions) || Object.keys(instructions).sort().join() !== 'headless,user' || !text(instructions.user) || !text(instructions.headless)) {
      throw new Error(`${filename} agent.session.instructions of an agent that runs in both modes must give a non-empty text for each: user and headless`);
    }
  } else if (!text(instructions)) {
    throw new Error(`${filename} agent.session.instructions must be a non-empty string`);
  }

  if (session.initialMessage !== undefined && typeof session.initialMessage !== 'function') {
    throw new Error(`${filename} agent.session.initialMessage must be a function when present`);
  }

  if (session.model !== undefined && (typeof session.model !== 'string' || !session.model.trim())) {
    throw new Error(`${filename} agent.session.model must be a non-empty string when present`);
  }

  if (session.effort !== undefined && !SESSION_EFFORTS.has(session.effort as string)) {
    throw new Error(`${filename} agent.session.effort must be one of low, medium, high, xhigh, max`);
  }

  if (session.preset !== undefined && !SESSION_PRESETS.has(session.preset as string)) {
    throw new Error(`${filename} agent.session.preset must be one of bridge-only, full`);
  }

  if (session.artifacts !== undefined) {
    if (typeof session.artifacts !== 'boolean') {
      throw new Error(`${filename} agent.session.artifacts must be a boolean when present`);
    }

    if (candidate.sdk !== 'claude') {
      throw new Error(`${filename} agent.session.artifacts is supported by the claude sdk only`);
    }
  }

  if (session.imageGeneration !== undefined) {
    if (typeof session.imageGeneration !== 'boolean') {
      throw new Error(`${filename} agent.session.imageGeneration must be a boolean when present`);
    }

    if (candidate.sdk !== 'codex') {
      throw new Error(`${filename} agent.session.imageGeneration is supported by the codex sdk only`);
    }
  }

  const validCwd =
    session.cwd === undefined ||
    typeof session.cwd === 'function' ||
    (typeof session.cwd === 'string' && Boolean(session.cwd.trim()));

  if (!validCwd) {
    throw new Error(`${filename} agent.session.cwd must be a non-empty string or a (workspaceId) => string function`);
  }

  if (session.environment !== undefined && typeof session.environment !== 'function') {
    throw new Error(`${filename} agent.session.environment must be a function when present`);
  }

  return candidate as unknown as AgentDeclaration;
}

// Remote agents (RemoteAgentDeclaration): what an
// installation extension's start() returned. Same hardness as validateAgent;
// repositoryAgents — the names of the catalog's own agents, which an
// extension never shadows (extensions.ts).

const REMOTE_KEYS = new Set(['kind', 'name', 'description', 'icon', 'notification', 'options', 'secrets', 'driver', 'recipients', 'modes', 'defaultMode']);
const REMOTE_DRIVER_VERBS = ['open', 'describe', 'read', 'say', 'answer', 'stop'];
const REMOTE_DRIVER_OPTIONAL_VERBS = ['fetchFile', 'list'];
const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function validateRemoteAgent(candidate: unknown, filename: string, repositoryAgents: ReadonlySet<string>): RemoteAgentDeclaration {
  if (!isObject(candidate)) {
    throw new Error(`${filename} start() must return a remote agent declaration object`);
  }

  const unknownKeys = Object.keys(candidate).filter(key => !REMOTE_KEYS.has(key));

  if (unknownKeys.length) {
    throw new Error(`${filename} remote agent has unknown keys: ${unknownKeys.join(', ')}`);
  }

  if (candidate.kind !== 'remote') {
    throw new Error(`${filename} remote agent kind must be "remote"`);
  }

  if (typeof candidate.name !== 'string' || !AGENT_NAME_PATTERN.test(candidate.name)) {
    throw new Error(`${filename} remote agent name must match ${AGENT_NAME_PATTERN}`);
  }

  const expectedName = path.basename(filename, '.ts');

  if (candidate.name !== expectedName) {
    throw new Error(`${filename} remote agent name must equal filename "${expectedName}"`);
  }

  if (RESERVED_DOMAINS.has(candidate.name) || RESERVED_AGENT_NAMES.has(candidate.name)) {
    throw new Error(`${filename} remote agent name "${candidate.name}" is reserved`);
  }

  if (repositoryAgents.has(candidate.name)) {
    throw new Error(`${filename} remote agent name "${candidate.name}" shadows a repository agent — extensions never shadow the repository's`);
  }

  if (typeof candidate.description !== 'string' || !candidate.description.trim()) {
    throw new Error(`${filename} remote agent description must be a non-empty string`);
  }

  if (candidate.icon !== undefined && (typeof candidate.icon !== 'string' || !candidate.icon.trim())) {
    throw new Error(`${filename} remote agent icon must be a non-empty string when present`);
  }

  if (candidate.notification !== undefined && !NOTIFICATION_LEVELS.has(candidate.notification as string)) {
    throw new Error(`${filename} remote agent notification must be one of silent, normal, urgent`);
  }

  if (candidate.options !== undefined) {
    const options = candidate.options;

    if (!isObject(options) || options.type !== 'object' || !isObject(options.properties)) {
      throw new Error(`${filename} remote agent options must be an object JSON Schema ({ type: "object", properties })`);
    }

    if (options.required !== undefined) {
      throw new Error(`${filename} remote agent options must not declare required fields — every option is optional`);
    }

    for (const [key, property] of Object.entries(options.properties)) {
      if (!AGENT_NAME_PATTERN.test(key) || !isObject(property)) {
        throw new Error(`${filename} remote agent options.properties.${key} must be a schema object under a snake_case name`);
      }
    }
  }

  if (candidate.secrets !== undefined) {
    const validSecrets =
      Array.isArray(candidate.secrets) &&
      candidate.secrets.every(name => typeof name === 'string' && SECRET_NAME_PATTERN.test(name)) &&
      new Set(candidate.secrets).size === candidate.secrets.length;

    if (!validSecrets) {
      throw new Error(`${filename} remote agent secrets must be an array of unique secret names when present`);
    }
  }

  const driver = candidate.driver;

  if (!isObject(driver)) {
    throw new Error(`${filename} remote agent driver must be an object`);
  }

  const unknownVerbs = Object.keys(driver).filter(key => !REMOTE_DRIVER_VERBS.includes(key) && !REMOTE_DRIVER_OPTIONAL_VERBS.includes(key));

  if (unknownVerbs.length) {
    throw new Error(`${filename} remote agent driver has unknown keys: ${unknownVerbs.join(', ')}`);
  }

  for (const verb of REMOTE_DRIVER_VERBS) {
    if (typeof driver[verb] !== 'function') {
      throw new Error(`${filename} remote agent driver.${verb} must be a function`);
    }
  }

  for (const verb of REMOTE_DRIVER_OPTIONAL_VERBS) {
    if (driver[verb] !== undefined && typeof driver[verb] !== 'function') {
      throw new Error(`${filename} remote agent driver.${verb} must be a function when present`);
    }
  }

  if (candidate.recipients !== undefined && !isNameList(candidate.recipients)) {
    throw new Error(`${filename} recipients must list unique agent or profile names`);
  }
  // Before the installation updates its passport the driver still loads for
  // its existing threads. Old kinds supported both modes, default user.
  const declaration = candidate.modes === undefined && candidate.defaultMode === undefined
    ? { ...candidate, modes: ['user', 'headless'], defaultMode: 'user' }
    : candidate;
  checkModes(declaration, filename);

  return declaration as unknown as RemoteAgentDeclaration;
}
