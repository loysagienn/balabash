// The declaration of an agent that runs on turns (sdk 'llm', `turns` in
// place of `session`) as validate-agent.ts checks it at boot: the whole
// turns block is required and typed, a session agent's keys do not mix
// with it, and a setting declared as a getter is the configuration's: the
// load does not read it.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAgent } from './validate-agent.ts';

const turns = () => ({
  instructions: (turnContract: string) => `You are a probe.\n\n${turnContract}`,
  charter: false,
  model: 'probe-model',
  fallbackModel: null,
  effort: 'high',
  transcript: { charLimit: 50_000, maxTotalChars: 200_000, historyLimit: 400 },
  limits: { maxIterations: 16, maxOutputTokens: 32_000 },
  keepaliveWindowMs: 0,
  status: async () => 'status',
});

const agent = (patch: Record<string, unknown> = {}) => ({
  name: 'probe',
  description: 'A probe.',
  sdk: 'llm',
  modes: ['user'],
  defaultMode: 'user',
  access: { nodes: ['projects'] },
  turns: turns(),
  ...patch,
});

const load = (declaration: Record<string, unknown>) => validateAgent({ agent: declaration }, 'probe.ts');

test('an agent that runs on turns is a declaration with sdk llm and a whole turns block', () => {
  const declaration = load(agent());

  assert.equal(declaration.sdk, 'llm');
  assert.ok('turns' in declaration && declaration.turns.model === 'probe-model');
  // A fallback model is a name. A setting may be a getter over the configuration:
  // the load does not read it, so a catalog loads whatever the environment holds.
  assert.ok(load(agent({ turns: { ...turns(), fallbackModel: 'spare', get model(): string { throw new Error('MAIN_MODEL is not set'); } } })));
});

test('the kinds do not mix: turns without sdk llm, a session or resumable with it', () => {
  assert.throws(() => load(agent({ session: { instructions: 'x' } })), /declares turns, not session or resumable/);
  assert.throws(() => load(agent({ resumable: true })), /declares turns, not session or resumable/);
  assert.throws(() => load(agent({ sdk: 'claude', session: { instructions: 'x' } })), /agent\.turns belongs to an agent that runs on turns/);
  assert.throws(() => load(agent({ sdk: 'gemini' })), /agent\.sdk must be one of claude, codex, llm/);
});

test('every field of turns is required and typed', () => {
  const bad = (patch: Record<string, unknown>, error: RegExp) => assert.throws(() => load(agent({ turns: { ...turns(), ...patch } })), error);

  assert.throws(() => load(agent({ turns: undefined })), /agent\.turns must be an object/);
  assert.throws(() => load(agent({ turns: { model: 'm' } })), /agent\.turns lacks: instructions, charter, fallbackModel, effort, transcript, limits, keepaliveWindowMs, status/);
  bad({ extra: 1 }, /agent\.turns has unknown keys: extra/);
  bad({ instructions: 'text' }, /instructions and agent\.turns\.status must be functions/);
  bad({ status: 'text' }, /instructions and agent\.turns\.status must be functions/);
  bad({ model: '' }, /agent\.turns\.model must be a non-empty string/);
  bad({ fallbackModel: '' }, /agent\.turns\.fallbackModel must be a non-empty string or null/);
  bad({ effort: 'extreme' }, /agent\.turns\.effort must be one of/);
  bad({ transcript: { charLimit: 50_000, maxTotalChars: 0, historyLimit: 400 } }, /agent\.turns\.transcript must give/);
  bad({ limits: { maxIterations: 16 } }, /agent\.turns\.limits must give/);
  bad({ keepaliveWindowMs: -1 }, /agent\.turns\.keepaliveWindowMs must be a non-negative number/);
});

test('the charter is held by the agent that writes it: turns.charter and the grant of set_charter go together', () => {
  const together = /set_charter in agent\.access\.addRoot and agent\.turns\.charter go together/;

  assert.ok(load(agent({ access: { nodes: ['projects'], addRoot: ['set_charter'] }, turns: { ...turns(), charter: true } })));
  assert.throws(() => load(agent({ turns: { ...turns(), charter: true } })), together);
  assert.throws(() => load(agent({ access: { nodes: ['projects'], addRoot: ['set_charter'] } })), together);
  assert.throws(() => load(agent({ sdk: 'claude', turns: undefined, session: { instructions: 'x' }, access: { nodes: ['projects'], addRoot: ['set_charter'] } })), together);
  assert.throws(() => load(agent({ turns: { ...turns(), charter: 'yes' } })), /agent\.turns\.charter must be a boolean/);
});

test('a session agent of both modes states a prompt for each; an agent of one mode states one', () => {
  const session = (patch: Record<string, unknown>) => agent({ sdk: 'claude', turns: undefined, session: { instructions: 'x' }, ...patch });
  const each = /agent\.session\.instructions of an agent that runs in both modes must give a non-empty text for each: user and headless/;
  const both = { modes: ['user', 'headless'], defaultMode: 'user' };

  assert.ok(load(session({})));
  assert.ok(load(session({ ...both, session: { instructions: { user: 'u', headless: 'h' } } })));
  assert.throws(() => load(session({ ...both })), each);
  assert.throws(() => load(session({ ...both, session: { instructions: { user: 'u' } } })), each);
  assert.throws(() => load(session({ ...both, session: { instructions: { user: 'u', headless: ' ' } } })), each);
  assert.throws(() => load(session({ ...both, session: { instructions: { user: 'u', headless: 'h', other: 'o' } } })), each);
  assert.throws(() => load(session({ session: { instructions: { user: 'u', headless: 'h' } } })), /agent\.session\.instructions must be a non-empty string/);
});

test('the ceiling of open child threads is a positive whole number', () => {
  const ceiling = /agent\.maxOpenChildren must be a positive integer when present/;

  assert.equal(load(agent({ maxOpenChildren: 5 })).maxOpenChildren, 5);
  assert.equal(load(agent()).maxOpenChildren, undefined);
  assert.throws(() => load(agent({ maxOpenChildren: 0 })), ceiling);
  assert.throws(() => load(agent({ maxOpenChildren: 2.5 })), ceiling);
  assert.throws(() => load(agent({ maxOpenChildren: '5' })), ceiling);
});
