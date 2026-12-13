import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { SHIP_USAGE } from './ship-plan.ts';

const CLI = fileURLToPath(new URL('./ship.ts', import.meta.url));

/** Runs ship.ts asynchronously in `repo.dir` so independent usage checks overlap instead of serializing Node startups. */
function runCli(repo: TempRepo, args: readonly string[] = []): Promise<CliRun> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd: repo.dir, env: repo.env, encoding: 'utf8' }, (error, stdout, stderr) => {
      const status = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
      resolve({ status, stdout, stderr });
    });
  });
}

/** Runs as its own process: ship.ts dispatches on import. Only refusals run here, which stop before any change to the repo or call to GitHub. */
describe('ship cli', { concurrency: true }, () => {
  it('prints its usage and exits 1 with no arguments', async (t) => {
    const repo = new TempRepo('ship-cli');
    t.after(() => repo.remove());
    const result = await runCli(repo);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr, `${SHIP_USAGE}\n`);
  });

  it('hands check, merge, pr and leftovers to their own commands', async (t) => {
    const repo = new TempRepo('ship-cli');
    t.after(() => repo.remove());
    const [check, merge, pr, leftovers] = await Promise.all([
      runCli(repo, ['check']),
      runCli(repo, ['merge']),
      runCli(repo, ['pr']),
      runCli(repo, ['leftovers']),
    ]);
    assert.equal(check.status, 1, check.stdout);
    assert.equal(check.stderr, 'usage: ship.ts check <repo dir>\n');
    assert.equal(merge.status, 1, merge.stdout);
    assert.match(merge.stderr, /^usage: ship\.ts merge <repo dir> \[--head <branch> \| --release <task>\]/);
    assert.equal(pr.status, 1, pr.stdout);
    assert.equal(pr.stderr, 'usage: ship.ts pr <repo dir> --head <branch> --approved <sha> [--note-file <path>]\n');
    assert.equal(leftovers.status, 1, leftovers.stdout);
    assert.equal(leftovers.stderr, 'usage: ship.ts leftovers <repo dir>\n');
  });

  it('refuses a plan with no chunk list before it touches the repo', async (t) => {
    const repo = new TempRepo('ship-cli');
    t.after(() => repo.remove());
    const plan = repo.write('plan.json', '{ "chunks": {} }');
    const result = await runCli(repo, [repo.dir, plan]);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr, `${plan}: expected { "chunks": [ ... ] }\n`);
  });

  it('wires the real deps for a repo repos.json lists, then stops at its first git read when the base does not exist', async (t) => {
    const repo = new TempRepo('ship-cli');
    t.after(() => repo.remove());
    repo.init().write('a.txt', 'a\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    repo.git('remote', 'add', 'origin', 'https://github.com/teamrig/teamrig.git');
    const head = repo.head();
    const plan = repo.write('plan.json', JSON.stringify({ chunks: [{ files: ['a.txt'], subject: 'core: a', body: 'why a' }] }));
    const result = await runCli(repo, [repo.dir, plan, 'refs/heads/no-such-base']);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /no-such-base/);
    assert.equal(repo.head(), head);
  });
});
