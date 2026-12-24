// The prompts of the session agents that run in both modes, as they are
// declared: each states a text for a user-facing thread and a text for a
// headless one. The headless text opens with the fact of a headless thread
// and addresses the agent's operator throughout — the user stays in it only
// as the owner of what the agent works on (the workspace, the projects, the
// decisions that are the user's alone), never as the one the agent talks to.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAgents, isSessionAgent, loadAgents, sessionInstructions } from '../src/capabilities/agent-catalog.ts';
import { HEADLESS_THREAD_NOTE, OUTPUT_NOTES } from './world/index.ts';

loadAgents();

const bothModes = getAgents().filter(isSessionAgent).filter(agent => agent.modes.length > 1);

// The user as the one the agent talks to in its thread.
const TALKS_TO_THE_USER = [
  /talk(s|ing)? to the user directly/i,
  /\b(ask|tell|asks|tells) the user\b/i,
  /\bthe user (asks|sets|says|catches|clearly|is satisfied|has no follow-ups)\b/i,
  /\bunless the user\b/i,
  /\bin this thread\b/i,
  /\bthe secretary\b/i,
];

test('the agents that work for an operator as well as for the user are these six', () => {
  assert.deepEqual(bothModes.map(agent => agent.name).sort(), ['architect', 'codex', 'designer', 'engineer', 'gardener', 'manager']);
  assert.ok(bothModes.every(agent => agent.defaultMode === 'user'));
});

for (const agent of bothModes) {
  test(`${agent.name}: a prompt for each mode — the headless one talks to the operator, the user-facing one to the user`, () => {
    const facing = sessionInstructions(agent.session, false);
    const headless = sessionInstructions(agent.session, true);

    assert.notEqual(facing, headless);
    assert.match(facing, /the user directly in a dedicated thread/);
    assert.ok(facing.includes(OUTPUT_NOTES.user) && !facing.includes(HEADLESS_THREAD_NOTE));
    assert.doesNotMatch(facing, /your operator/);

    assert.ok(headless.includes(HEADLESS_THREAD_NOTE) && headless.includes(OUTPUT_NOTES.headless));

    for (const pattern of TALKS_TO_THE_USER) {
      assert.doesNotMatch(headless, pattern, `${agent.name}: the headless prompt speaks of the user as its interlocutor`);
    }
  });
}
