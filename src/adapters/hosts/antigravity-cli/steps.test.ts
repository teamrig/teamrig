import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostSteps } from './steps.ts';

/**
 * The long flags `agy --help` lists on agy 1.5.22 that a step may name, read from the program itself: a step's flag
 * must be one of these, never a string the code only repeats to itself.
 */
const AGY_FLAGS: ReadonlySet<string> = new Set(['--continue', '--conversation', '--resume', '--model', '--effort', '--prompt-interactive', '--print']);

/** The `--flag` words of a step's text. */
function flagsOf(step: string): readonly string[] {
  return step.match(/--[a-z][a-z-]*/g) ?? [];
}

const SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';

describe('Antigravity CLI steps', () => {
  it('names its session commands, a reload being an exit and a continue of the latest session', () => {
    assert.equal(hostSteps.reloadPlugins, '/exit, then agy --continue in the same folder');
    assert.equal(hostSteps.exit, '/exit');
    assert.equal(hostSteps.pluginCommand('teamrig'), '!teamrig');
  });

  it('resumes a session by --conversation, the flag every studied agy version names (T6579)', () => {
    assert.equal(hostSteps.resume(SESSION), `agy --conversation ${SESSION}`);
    assert.equal(hostSteps.updateHost, 'agy update');
  });

  it("updates the plugin by its own kit and skills copy, naming no marketplace agy lacks (T6685)", () => {
    assert.equal(
      hostSteps.updatePlugin('teamrig', 'market-one'),
      'teamrig kit update --yes, then teamrig setup skills --host antigravity-cli --yes',
    );
  });

  it('names only its sign-in by hand, no hooks trust its declaration leaves unproved (T7022)', () => {
    assert.deepEqual(hostSteps.byHand?.('teamrig'), ['sign in to Antigravity CLI when agy asks at its first start']);
  });

  it("names only flags agy's own help lists in the steps that run agy", () => {
    for (const step of [hostSteps.reloadPlugins, hostSteps.resume(SESSION), hostSteps.updateHost]) {
      for (const flag of flagsOf(step)) {
        assert.ok(AGY_FLAGS.has(flag), `${step} names ${flag}, which agy 1.5.22's help lacks`);
      }
    }
  });
});
