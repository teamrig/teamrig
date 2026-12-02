import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostSteps } from './steps.ts';

describe('Antigravity CLI steps', () => {
  it('names its session commands, a reload being an exit and a continue of the latest session', () => {
    assert.equal(hostSteps.reloadPlugins, '/exit, then agy --continue in the same folder');
    assert.equal(hostSteps.exit, '/exit');
    assert.equal(hostSteps.pluginCommand('teamrig'), '!teamrig');
  });

  it('names its agy program commands in a terminal, a plugin update being a reinstall', () => {
    assert.equal(hostSteps.resume('6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5'), 'agy --resume 6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5');
    assert.equal(hostSteps.updatePlugin('teamrig', 'teamrig'), 'agy plugin install teamrig@teamrig');
    assert.equal(hostSteps.updateHost, 'agy update');
  });
});
