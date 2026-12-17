import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claudeCodeVersion, CLAUDE_CODE_VERSION, hostSteps } from './steps.ts';

describe('Claude Code steps', () => {
  it('names its slash commands in a session', () => {
    assert.equal(hostSteps.reloadPlugins, '/reload-plugins');
    assert.equal(hostSteps.exit, '/exit');
    assert.equal(hostSteps.pluginCommand('teamrig'), '/teamrig');
  });

  it('names its claude program commands in a terminal', () => {
    assert.equal(hostSteps.resume('0f3c2a1b'), 'claude --resume 0f3c2a1b');
    assert.equal(hostSteps.updatePlugin('teamrig', 'teamrig'), 'claude plugin update teamrig@teamrig');
    assert.equal(hostSteps.updateHost, 'claude update');
  });

  it('names its sign-in and the folder trust as what a person does by hand after a plugin install (T7022)', () => {
    assert.deepEqual(hostSteps.byHand?.('teamrig'), [
      'sign in: run claude, then type /login if it says you are not signed in',
      'trust each of the team\'s project folders when claude asks at its first session there',
    ]);
  });

  it("reads the running Claude Code from $AI_AGENT, a hook's or the Bash tool's", () => {
    assert.equal(claudeCodeVersion({ AI_AGENT: 'claude-code_2-1-300_harness' }), '2.1.300');
    assert.equal(claudeCodeVersion({ AI_AGENT: 'claude-code_2-1-139_agent' }), '2.1.139');
    assert.equal(claudeCodeVersion({ AI_AGENT: 'claude-code_3-0-0' }), '3.0.0');
  });

  it('knows no version without $AI_AGENT or from another agent', () => {
    assert.equal(claudeCodeVersion({}), undefined);
    assert.equal(claudeCodeVersion({ AI_AGENT: 'cursor_1-2-3' }), undefined);
    assert.equal(claudeCodeVersion({ AI_AGENT: 'claude-code_2-1-300x' }), undefined);
  });

  it('keeps its floor at 2.1.139, the first Claude Code that starts exec-form hooks, and reads the version with it', () => {
    assert.equal(hostSteps.version, CLAUDE_CODE_VERSION);
    assert.equal(CLAUDE_CODE_VERSION.minimum, '2.1.139');
    assert.equal(CLAUDE_CODE_VERSION.running({ AI_AGENT: 'claude-code_2-1-138_agent' }), '2.1.138');
  });
});
