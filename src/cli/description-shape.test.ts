import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness, EVENTS_PATH } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const WHOLE = 'What: Print tasks in sections. Why: people cannot read them. Done when: show prints the sections.';

/** The shape NOTE lines a run printed. */
function shapeNotes(stderr: readonly string[]): readonly string[] {
  return stderr.filter((line) => line.includes('description lacks'));
}

describe('runCli: add and update name what a description lacks, never refusing it (T7379)', () => {
  it('adds a task whose description lacks sections, with a NOTE naming them', async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Read tasks', '--description', 'Users wait on it.', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    assert.deepEqual(shapeNotes(added.stderr).map((line) => line.slice(0, 49)), ["NOTE T1's description lacks Why, Done when: write"]);
  });

  it('prints no NOTE for a description in the whole shape', async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Read tasks', '--description', WHOLE, '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    assert.deepEqual(shapeNotes(added.stderr), []);
  });

  it('says what a dry run lacks before anything is written', async () => {
    const kit = new CliHarness();
    const dry = await kit.run(['add', '--title', 'Read tasks', '--description', 'What: Print them.', '--priority', 'p2', '--dry-run', '--session', 'alpha']);
    assert.equal(dry.code, EXIT.ok, dry.stdout.join('\n'));
    assert.match(shapeNotes(dry.stderr)[0] ?? '', /^NOTE the description lacks Why, Done when: /u);
  });

  it('notes an update of the description only, and keeps each text in the history', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Read tasks', '--description', 'Users wait on it.', '--priority', 'p2', '--session', 'alpha']);
    const noted = await kit.run(['update', 'T1', '--note', 'started', '--session', 'alpha']);
    assert.deepEqual(shapeNotes(noted.stderr), []);
    const partial = await kit.run(['update', 'T1', '--description', 'What: Print them. Why: unread.', '--session', 'alpha']);
    assert.equal(partial.code, EXIT.ok, partial.stdout.join('\n'));
    assert.match(shapeNotes(partial.stderr)[0] ?? '', /^NOTE T1's description lacks Done when: /u);
    const whole = await kit.run(['update', 'T1', '--description', WHOLE, '--session', 'alpha']);
    assert.deepEqual(shapeNotes(whole.stderr), []);
    // The first text stays in the register's events, which the create line of show leaves out.
    assert.match(kit.files.get(EVENTS_PATH) ?? '', /"description":"Users wait on it\."/u);
    const shown = await kit.run(['show', 'T1', '--history', '--session', 'alpha']);
    const history = shown.stdout.join('\n');
    assert.match(history, / alpha update description="What: Print them\. Why: unread\."/u);
    assert.match(history, / alpha update description="What: Print tasks in sections\./u);
  });
});
