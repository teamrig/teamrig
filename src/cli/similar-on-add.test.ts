import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const PANE = ['--title', 'Pane crashes when the register file is empty', '--description', 'Opening the pane with an empty events.jsonl throws in fold.', '--priority', 'p2', '--session', 'alpha'];
const LIKE_PANE = ['--title', 'Pane crash on an empty register file', '--description', 'The pane throws in fold when events.jsonl is empty.', '--priority', 'p2', '--session', 'alpha'];
const OTHER = ['--title', 'Translate the guide to French', '--description', 'Users in France asked for it.', '--priority', 'p3', '--session', 'alpha'];

function similarNotes(lines: readonly string[]): readonly string[] {
  return lines.filter((line) => line.startsWith('NOTE similar:'));
}

describe('runCli: add names the active tasks most like the new one (T4601)', () => {
  it('prints a NOTE naming a near-duplicate active task, the task still written', async () => {
    const kit = new CliHarness();
    assert.equal((await kit.run(['add', ...PANE])).code, EXIT.ok);
    const added = await kit.run(['add', ...LIKE_PANE]);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.match(added.stdout[0] ?? '', /^ADDED T2 /);
    const notes = similarNotes(added.stderr);
    assert.equal(notes.length, 1, added.stderr.join('\n'));
    assert.match(notes[0] ?? '', /^NOTE similar: T1 Pane crashes when the register file is empty \(0\.\d\d\): drop or merge the new task if it is the same work$/);
  });

  it('prints nothing for unrelated work, nor for a task like a done one', async () => {
    const kit = new CliHarness();
    await kit.run(['add', ...PANE]);
    const other = await kit.run(['add', ...OTHER]);
    assert.deepEqual([other.code, similarNotes(other.stderr)], [EXIT.ok, []]);

    assert.equal((await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha'])).code, EXIT.ok);
    const afterDrop = await kit.run(['add', ...LIKE_PANE]);
    assert.deepEqual([afterDrop.code, similarNotes(afterDrop.stderr)], [EXIT.ok, []]);
  });

  it('--dry-run prints the NOTE and writes nothing', async () => {
    const kit = new CliHarness();
    await kit.run(['add', ...PANE]);
    const dry = await kit.run(['add', ...LIKE_PANE, '--dry-run']);
    assert.equal(dry.code, EXIT.ok, dry.stderr.join('\n'));
    assert.equal(similarNotes(dry.stderr).length, 1, dry.stderr.join('\n'));
    assert.deepEqual(dry.stdout, ['DRY-RUN nothing written: no task added, no issue opened, no one told']);

    const shown = await kit.run(['show', 'T2', '--session', 'alpha']);
    assert.notEqual(shown.code, EXIT.ok, 'the dry run wrote no T2');
    const next = await kit.run(['add', ...OTHER]);
    assert.match(next.stdout[0] ?? '', /^ADDED T2 /, 'the next real add takes the id the dry run did not');
  });

  it('--dry-run says when no active task is that close', async () => {
    const kit = new CliHarness();
    const dry = await kit.run(['add', ...OTHER, '--dry-run']);
    assert.equal(dry.code, EXIT.ok, dry.stderr.join('\n'));
    assert.deepEqual(similarNotes(dry.stderr), ['NOTE similar: none at or above 0.35 (register.similarThreshold)']);
  });

  it('refuses --dry-run with --team naming another team', async () => {
    const kit = new CliHarness();
    const refused = await kit.run(['add', ...OTHER, '--team', 'elsewhere', '--dry-run']);
    assert.equal(refused.code, EXIT.usage);
    assert.match([...refused.stdout, ...refused.stderr].join('\n'), /--dry-run works on an add to your own team/);
  });
});
