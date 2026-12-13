import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const WARN = /^WARN T1 is a task owner asked for, and this (\w+) change gave no --note: say why on such a change/;

/** T1, asked for by the owner and owned by alpha: what a leader's change on it is a call on. */
async function ownerAsked(): Promise<CliHarness> {
  const kit = new CliHarness();
  const added = await kit.run(['add', '--title', 'Ship the docs', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--source', 'owner', '--session', 'lead']);
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  return kit;
}

function warned(stderr: readonly string[]): string[] {
  return stderr.flatMap((line) => WARN.exec(line)?.[1] ?? []);
}

describe("update: a leader's noteless call on what the owner asked for (T5682)", () => {
  it('warns on an update with no note, and the write stands', async () => {
    const kit = await ownerAsked();
    const moved = await kit.run(['update', 'T1', '--due', '2030-01-20', '--session', 'lead']);
    assert.equal(moved.code, EXIT.ok, moved.stderr.join('\n'));
    assert.deepEqual(warned(moved.stderr), ['dates']);
    assert.match((await kit.run(['show', 'T1'])).stdout.join('\n'), /due 01-20/);
  });

  it('stays quiet with a note, and for the task owner itself', async () => {
    const kit = await ownerAsked();
    assert.deepEqual(warned((await kit.run(['update', 'T1', '--priority', 'p1', '--note', 'the release needs it', '--session', 'lead'])).stderr), []);
    assert.deepEqual(warned((await kit.run(['update', 'T1', '--priority', 'p2', '--session', 'alpha'])).stderr), []);
  });
});
