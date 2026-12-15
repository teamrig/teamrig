import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostSteps } from './steps.ts';

describe('Codex CLI steps', () => {
  it('names its session commands, a reload being an exit and a resume of the latest session', () => {
    assert.equal(hostSteps.reloadPlugins, '/exit, then codex resume --last in the same folder');
    assert.equal(hostSteps.exit, '/exit');
    assert.equal(hostSteps.pluginCommand('teamrig'), '!teamrig');
  });

  it('names its codex program commands in a terminal', () => {
    assert.equal(hostSteps.resume('019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b'), 'codex resume 019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b');
    assert.equal(hostSteps.updatePlugin('teamrig', 'teamrig'), 'codex plugin add teamrig@teamrig');
    assert.equal(hostSteps.updateHost, 'codex update');
  });

  it("names its login and the plugin's hooks trust in /hooks as what a person does by hand after an install (T7022)", () => {
    assert.deepEqual(hostSteps.byHand?.('teamrig'), [
      'sign in to Codex CLI: codex login',
      "in a codex session, type /hooks and trust each of teamrig's hooks",
    ]);
  });
});
