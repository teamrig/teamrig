import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionStart } from '../../../plugin-api/index.ts';
import { AntigravityLaunchRefusedError, launchArgs, PROGRAM } from './launch-args.ts';

const EMPTY: SessionStart = {
  name: undefined,
  model: undefined,
  effort: undefined,
  resume: undefined,
  settingsFile: undefined,
  prompt: undefined,
  sandbox: undefined,
  approval: undefined,
  network: undefined,
  pinsInConfig: false,
  writeFolders: [],
};

describe("Antigravity CLI's launchArgs", () => {
  it('targets the agy binary and passes nothing for an empty start', () => {
    assert.equal(PROGRAM, 'agy');
    assert.deepEqual(launchArgs(EMPTY), []);
  });

  it('passes --conversation, --model, --effort, --add-dir, and --prompt-interactive, and ignores name and settingsFile', () => {
    const args = launchArgs({
      ...EMPTY,
      name: 'ignored-display-name',
      resume: 'conv-7f3a',
      model: 'gemini-4-neon',
      effort: 'high',
      settingsFile: '/home/me/settings.json',
      writeFolders: ['/team/tasks', '/team/rules'],
      prompt: 'read your handover',
    });
    assert.deepEqual(args, [
      '--conversation',
      'conv-7f3a',
      '--model',
      'gemini-4-neon',
      '--effort',
      'high',
      '--add-dir',
      '/team/tasks',
      '--add-dir',
      '/team/rules',
      '--prompt-interactive',
      'read your handover',
    ]);
  });

  it('refuses a resume id or write folder starting with "-" so neither is read as a flag', () => {
    assert.throws(() => launchArgs({ ...EMPTY, resume: '--dangerously-skip-permissions' }), AntigravityLaunchRefusedError);
    assert.throws(() => launchArgs({ ...EMPTY, writeFolders: ['--sandbox'] }), AntigravityLaunchRefusedError);
  });
});
