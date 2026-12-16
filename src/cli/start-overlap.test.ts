import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CliHarness, TEAM } from '../testing/cli-harness.ts';
import { MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { FakeTaskFilesGit } from '../testing/fake-task-files-git.ts';
import { EXIT } from './runtime.ts';

const REPOS = { delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT } } } };
const AREAS = { github: { areaOwners: { 'area:guard': 'alpha' }, areaPaths: { 'area:guard': ['src/guard/**'] } } };
const ORDER = 'agree an order: one sets --after on the other, or waits on it';

/** alpha's T1 and bravo's T2, each added with `extra` flags. */
async function twoTasks(kit: CliHarness, extra: readonly string[] = []): Promise<void> {
  for (const [title, owner] of [
    ['Parser cache', 'alpha'],
    ['Parser errors', 'bravo'],
  ]) {
    const added = await kit.run(['add', '--title', title ?? '', '--description', 'what and why', '--priority', 'p2', '--owner', owner ?? '', '--session', 'lead', ...(owner === 'bravo' ? extra : [])]);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  }
}

function branches(t1: readonly string[], t2: readonly string[] | undefined): FakeTaskFilesGit {
  return new FakeTaskFilesGit().repo(MAIN_CHECKOUT, 'acme/app').worktree(MAIN_CHECKOUT, '/wt/t1', 'feat/t1-parser-cache', t1).worktree(MAIN_CHECKOUT, '/wt/t2', 'feat/t2-parser-errors', t2);
}

describe('teamrig set --status in-progress names other work in its files and areas (T3190)', () => {
  it("names another task changing the same file and tells its owner once, at the first start only", async () => {
    const kit = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(kit);
    const taskFiles = branches(['src/parser.ts', 'docs/a.md'], ['src/parser.ts']);
    const started = await kit.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles });
    assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
    assert.deepEqual(started.stderr.filter((line) => line.includes('T1')), [
      `NOTE T2 shares files acme/app:src/parser.ts with T1 (owner alpha); ${ORDER}`,
      `NOTE alpha has an inbox line: T2 (bravo) started and shares files acme/app:src/parser.ts with your T1; agree an order with bravo: one sets --after on the other, or waits on it`,
    ]);

    await kit.run(['set', 'T2', '--status', 'waiting', '--waits', 'time:2030-01-09T10:00:00Z', '--note', 'paused', '--session', 'bravo']);
    const resumed = await kit.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles });
    assert.deepEqual(resumed.stderr.filter((line) => line.includes('T1')), [`NOTE T2 shares files acme/app:src/parser.ts with T1 (owner alpha); ${ORDER}`], 'a resume names it, and tells no one again');
  });

  it("reads each head's committed paths once across starts, and only the started task's uncommitted work", async () => {
    const kit = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(kit);
    const taskFiles = new FakeTaskFilesGit()
      .repo(MAIN_CHECKOUT, 'acme/app')
      .worktree(MAIN_CHECKOUT, '/wt/t1', 'feat/t1-parser-cache', ['src/a.ts'], { uncommitted: ['src/parser.ts'] })
      .worktree(MAIN_CHECKOUT, '/wt/t2', 'feat/t2-parser-errors', ['src/b.ts'], { uncommitted: ['src/parser.ts'] });
    const first = await kit.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles });
    assert.equal(first.code, EXIT.ok, first.stderr.join('\n'));
    assert.deepEqual(first.stderr, [], "another task's uncommitted work is not read, so it names no overlap");
    assert.deepEqual([taskFiles.committedReads, taskFiles.uncommittedReads], [['/wt/t1', '/wt/t2'], ['/wt/t2']]);

    const second = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha'], { taskFiles });
    assert.equal(second.code, EXIT.ok, second.stderr.join('\n'));
    assert.deepEqual([taskFiles.committedReads, taskFiles.uncommittedReads], [['/wt/t1', '/wt/t2'], ['/wt/t2', '/wt/t1']], 'the second start reads no committed paths again');
  });

  it('names a task touching the same area through other files', async () => {
    const kit = new CliHarness({ ...TEAM, ...REPOS, ...AREAS });
    await twoTasks(kit);
    const started = await kit.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles: branches(['src/guard/a.ts'], ['src/guard/b.ts']) });
    assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
    assert.equal(started.stderr[0], `NOTE T2 shares areas area:guard with T1 (owner alpha); ${ORDER}`);
  });

  it('names nothing once the two have an agreed order, or when the started task has no branch yet', async () => {
    const ordered = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(ordered, ['--after', 'T1']);
    const after = await ordered.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles: branches(['src/parser.ts'], ['src/parser.ts']) });
    assert.deepEqual([after.code, after.stderr.filter((line) => line.includes('shares'))], [EXIT.ok, []]);

    const fresh = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(fresh);
    const taskFiles = new FakeTaskFilesGit().repo(MAIN_CHECKOUT, 'acme/app').worktree(MAIN_CHECKOUT, '/wt/t1', 'feat/t1-parser-cache', ['src/parser.ts']);
    const unbranched = await fresh.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles });
    assert.deepEqual([unbranched.code, unbranched.stderr], [EXIT.ok, []]);
  });

  it('check flags OVERLAP on each of two in-progress tasks sharing a file with no agreed order, and start shows its own', async () => {
    const kit = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(kit);
    const taskFiles = branches(['src/parser.ts'], ['src/parser.ts']);
    for (const [id, session] of [
      ['T1', 'alpha'],
      ['T2', 'bravo'],
    ]) {
      const started = await kit.run(['set', id ?? '', '--status', 'in-progress', '--session', session ?? ''], { taskFiles });
      assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
    }
    const checked = await kit.run(['check', '--all'], { taskFiles });
    assert.deepEqual(
      checked.stdout.filter((line) => line.startsWith('OVERLAP')).map((line) => line.slice(0, line.indexOf(') T') + 4)),
      [
        `OVERLAP (shares files acme/app:src/parser.ts with T2 (owner bravo), no order agreed: one sets --after on the other, or waits on it) T1`,
        `OVERLAP (shares files acme/app:src/parser.ts with T1 (owner alpha), no order agreed: one sets --after on the other, or waits on it) T2`,
      ],
    );
    const start = await kit.run(['start', '--session', 'alpha'], { taskFiles });
    assert.equal(start.code, EXIT.ok, start.stderr.join('\n'));
    assert.ok(start.stdout.includes(`OVERLAP 1 (shares files acme/app:src/parser.ts with T2 (owner bravo), ${ORDER.replace('agree an order', 'no order agreed')})`), start.stdout.join('\n'));
  });

  it('writes the start and warns when a worktree cannot be read', async () => {
    const kit = new CliHarness({ ...TEAM, ...REPOS });
    await twoTasks(kit);
    const started = await kit.run(['set', 'T2', '--status', 'in-progress', '--session', 'bravo'], { taskFiles: branches(['src/parser.ts'], undefined) });
    assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
    assert.match(started.stdout[0] ?? '', /^SET T2 in-progress/u);
    assert.deepEqual(started.stderr, ['WARN overlap with T2 not read for T2: the changes of /wt/t2 could not be read']);
  });
});
