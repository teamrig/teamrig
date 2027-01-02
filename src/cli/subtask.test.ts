import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

/** A team with T1, alpha's, and a sub-team leader bravo over charlie. */
async function team(): Promise<CliHarness> {
  const kit = new CliHarness({ sessions: ['lead', 'alpha', 'bravo', 'charlie'], roles: { lead: 'lead' }, leads: { bravo: ['charlie'] } });
  const added = await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  return kit;
}

function said(result: { readonly stdout: readonly string[]; readonly stderr: readonly string[] }): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

describe('runCli: subtask, the numbered steps of a task (T5202)', () => {
  it('adds steps numbered from 1, and moves one through done, reopen and drop', async () => {
    const kit = await team();
    const first = await kit.run(['subtask', 'add', 'T1', '--title', 'Write the specs', '--session', 'alpha']);
    assert.equal(first.code, EXIT.ok, first.stderr.join('\n'));
    assert.match(first.stdout[0] ?? '', /^SUBTASK 1 ADDED T1 /);
    const second = await kit.run(['subtask', 'add', 'T1', '--title', 'Ship it', '--session', 'alpha']);
    assert.match(second.stdout[0] ?? '', /^SUBTASK 2 ADDED T1 /);
    for (const [action, word] of [['done', 'DONE'], ['reopen', 'REOPENED'], ['drop', 'DROPPED']]) {
      const moved = await kit.run(['subtask', action ?? '', 'T1.1', '--session', 'alpha']);
      assert.equal(moved.code, EXIT.ok, moved.stderr.join('\n'));
      assert.match(moved.stdout[0] ?? '', new RegExp(`^SUBTASK 1 ${word} T1 `));
    }
    const third = await kit.run(['subtask', 'add', 'T1', '--title', 'Tell the lead', '--session', 'alpha']);
    assert.match(third.stdout[0] ?? '', /^SUBTASK 3 ADDED T1 /, 'a dropped step keeps its number');
  });

  it('lets the lead keep any task\'s steps, and refuses a session that neither owns the task nor leads its owner', async () => {
    const kit = await team();
    const byLead = await kit.run(['subtask', 'add', 'T1', '--title', 'Write the specs', '--session', 'lead']);
    assert.equal(byLead.code, EXIT.ok, byLead.stderr.join('\n'));
    const byPeer = await kit.run(['subtask', 'done', 'T1.1', '--session', 'bravo']);
    assert.equal(byPeer.code, EXIT.refused);
    assert.match(said(byPeer), /only the owner \(alpha\) or .* changes the subtasks of T1/);
  });

  it('lets a sub-lead keep its member\'s steps', async () => {
    const kit = await team();
    await kit.run(['add', '--title', 'Charlie work', '--description', 'what and why', '--priority', 'p1', '--session', 'charlie']);
    const bySubLead = await kit.run(['subtask', 'add', 'T2', '--title', 'One step', '--session', 'bravo']);
    assert.equal(bySubLead.code, EXIT.ok, bySubLead.stderr.join('\n'));
  });

  it('refuses a step the task lacks, a move from where the step is not, and a blank or too long title', async () => {
    const kit = await team();
    assert.match(said(await kit.run(['subtask', 'done', 'T1.1', '--session', 'alpha'])), /T1: there is no subtask 1/);
    await kit.run(['subtask', 'add', 'T1', '--title', 'Write the specs', '--session', 'alpha']);
    assert.match(said(await kit.run(['subtask', 'reopen', 'T1.1', '--session', 'alpha'])), /T1: subtask 1 is open/);
    assert.match(said(await kit.run(['subtask', 'add', 'T1', '--title', ' ', '--session', 'alpha'])), /T1: a subtask title is blank/);
    const long = await kit.run(['subtask', 'add', 'T1', '--title', 'x'.repeat(141), '--session', 'alpha']);
    assert.equal(long.code, EXIT.refused);
    assert.match(said(long), /T1: the title has 141 characters; the limit is 140/);
  });

  it('needs a title on add, and a step written as <task>.<n> on the rest', async () => {
    const kit = await team();
    const untitled = await kit.run(['subtask', 'add', 'T1', '--session', 'alpha']);
    assert.equal(untitled.code, EXIT.usage);
    assert.match(said(untitled), /--title is required/);
    const bare = await kit.run(['subtask', 'done', 'T1', '--session', 'alpha']);
    assert.equal(bare.code, EXIT.usage);
    assert.match(said(bare), /"T1" is not a subtask like T12\.3/);
  });
});
