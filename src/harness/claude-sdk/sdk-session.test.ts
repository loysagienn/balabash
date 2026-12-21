// What a Claude session adds to the environment of its CLI process: the
// CLI's own switches, each asked for by an option of the session.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionEnv } from './sdk-session.ts';

describe('sessionEnv', () => {
  it('carries the auto-compact window, the two switches of every session and the caller’s variables, and nothing else by default', () => {
    assert.deepEqual(sessionEnv({ env: { WORKSPACE_DB: '/db' } }, {}), {
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '700000',
      WORKSPACE_DB: '/db',
      ENABLE_TOOL_SEARCH: 'true',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    });
  });

  it('takes the auto-compact window of the installation when its environment names one', () => {
    assert.equal(sessionEnv({}, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: ' 500k ' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '500k');
    assert.equal(sessionEnv({}, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '700000');
  });

  it('switches the reminder of a silent session off in an unattended session only', () => {
    assert.equal(sessionEnv({ unattended: true }).CLAUDE_CODE_SILENT_TURN_REMINDER, '0');
    assert.equal('CLAUDE_CODE_SILENT_TURN_REMINDER' in sessionEnv({}), false);
    assert.equal('CLAUDE_CODE_SILENT_TURN_REMINDER' in sessionEnv({ unattended: false }), false);
  });

  it('switches Artifacts on when the session asks for them', () => {
    assert.equal(sessionEnv({ artifacts: true }).CLAUDE_CODE_ARTIFACT, '1');
    assert.equal('CLAUDE_CODE_ARTIFACT' in sessionEnv({}), false);
  });
});
