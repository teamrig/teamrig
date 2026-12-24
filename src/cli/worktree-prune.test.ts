import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE_SESSION, CliHarness } from '../testing/cli-harness.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import { EXIT } from './runtime.ts';

const DROPPED = '/w/fix-t1-parser';
const OPEN = '/w/t2-routes';
const TAB = { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION };

/** Team app, where alpha dropped T1 and still has T2 open, with a clean worktree of each and one of bravo's T3. */
async function teamWorld(answers: FakeGitAnswers = {}): Promise<{ kit: CliHarness; git: FakeWorktreeGit; ports: WorktreePorts }> {
  const kit = new CliHarness();
  for (const [owner, title] of [['alpha', 'Parser'], ['alpha', 'Routes'], ['bravo', 'Docs']] as const) {
    const added = await kit.run(['add', '--session', 'lead', '--owner', owner, '--title', title, '--description', `${title} work.`, '--priority', 'p1']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  }
  const dropped = await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'given up', '--session', 'alpha']);
  assert.equal(dropped.code, EXIT.ok, dropped.stdout.join('\n'));
  const files = new FakeWorktreeFiles({ [`${DROPPED}/a.ts`]: { kind: 'file' }, [`${OPEN}/a.ts`]: { kind: 'file' } });
  const git = new FakeWorktreeGit(
    {
      worktrees: [
        { path: '/w/main', branch: 'main', locked: undefined, head: undefined },
        { path: DROPPED, branch: 'fix/t1-parser', locked: undefined, head: undefined },
        { path: OPEN, branch: 't2-routes', locked: undefined, head: undefined },
        { path: '/w/t3-docs', branch: 't3-docs', locked: undefined, head: undefined },
      ],
      changes: [],
      tracked: ['a.ts'],
      defaultBase: 'origin/main',
      commitsNotOn: 0,
      at: { [DROPPED]: {}, [OPEN]: {} },
      ...answers,
    },
    (top) => files.delete(top),
  );
  return { kit, git, ports: { git, files } };
}

describe('runCli: worktree prune (T5570)', () => {
  it("lists the caller's worktrees of finished tasks and removes nothing without --yes", async () => {
    const { kit, git, ports } = await teamWorld();
    const result = await kit.run(['worktree', 'prune', '--session', 'alpha'], { worktrees: ports, env: TAB });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, [
      `would remove ${DROPPED} (T1) and its branch fix/t1-parser: every commit of it is on origin/main`,
      'worktrees: 1 to remove, 0 of finished tasks kept; left alone: 1 of your unfinished tasks, 1 of other sessions, 0 naming no task',
      'dry run: nothing removed; give --yes to remove them, and the files git ignores in them',
    ]);
    assert.deepEqual(git.steps, []);
  });

  it('removes them and their branches with --yes', async () => {
    const { kit, git, ports } = await teamWorld();
    const result = await kit.run(['worktree', 'prune', '--yes', '--session', 'alpha'], { worktrees: ports, env: TAB });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(git.steps.length, 2);
    assert.match(git.steps[0] ?? '', /^worktree remove \/w\/fix-t1-parser in /);
    assert.match(git.steps[1] ?? '', /^branch -D fix\/t1-parser in /);
    assert.match(result.stdout.at(-1) ?? '', /^OK worktrees: 1 removed, 0 of finished tasks kept/);
  });

  it("removes none of the sessions' it leads", async () => {
    const { kit, git, ports } = await teamWorld();
    const result = await kit.run(['worktree', 'prune', '--yes', '--session', 'lead'], { worktrees: ports, env: TAB });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /3 of other sessions/);
    assert.deepEqual(git.steps, []);
  });

  it('ends FAILED when a removal failed', async () => {
    const { kit, ports } = await teamWorld({ removal: { ok: false, reason: 'fatal: busy' } });
    const result = await kit.run(['worktree', 'prune', '--yes', '--session', 'alpha'], { worktrees: ports, env: TAB });
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout.at(-1), 'FAILED 1 worktree(s) not removed; the rest carried out');
  });

  it('refuses a caller that names no session, and a run outside a team', async () => {
    const { kit, git, ports } = await teamWorld();
    const unnamed = await kit.run(['worktree', 'prune', '--yes'], { worktrees: ports, env: TAB });
    assert.equal(unnamed.code, EXIT.refused);
    assert.match(unnamed.stdout.join('\n'), /nothing names it: give --session <id\|name>/);
    const teamless = await new CliHarness(null, null).run(['worktree', 'prune', '--yes'], { worktrees: ports });
    assert.equal(teamless.code, EXIT.refused);
    assert.match(teamless.stdout.join('\n'), /is in no team, so no register tells which worktrees are yours/);
    assert.deepEqual(git.steps, []);
  });
});
