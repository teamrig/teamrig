import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./local.ts', import.meta.url));

describe('local (the local gate CLI)', () => {
  let repo: TempRepo;
  // The repo with one committed file, built once with git and copied by each test that needs it (T5032).
  let template: TempRepo;
  let committed: { readonly head: string; readonly tree: string };
  before(() => {
    template = new TempRepo('local-cli-template').init();
    template.write('a.txt', 'a\n');
    template.git('add', '-A');
    template.git('commit', '-q', '-m', 'a');
    committed = { head: template.git('rev-parse', 'HEAD').trim(), tree: template.git('rev-parse', 'HEAD^{tree}').trim() };
  });
  beforeEach(() => {
    repo = new TempRepo('local-cli');
  });
  afterEach(() => repo.remove());
  after(() => template.remove());

  /** Starts this test's repo at one committed file, and returns the commit and its tree. */
  function commit(): { readonly head: string; readonly tree: string } {
    repo.copyFrom(template);
    return committed;
  }

  /** Writes a pass record for the tree, as an earlier run would. */
  function recordPass(tree: string, head: string): void {
    repo.write(`.git/local-ci/${tree}.json`, JSON.stringify({ tree, commit: head, checks: ['scrub: tree'], passedAt: '2026-10-15T10:00:00.000Z', node: 'v22.0.0' }));
  }

  it('runs the checks on a tree with no record and stops at the first failure', () => {
    commit();
    const result = repo.run(CLI);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^FAIL: scrub: tree \(exit 1, \d+s\)$/m);
    assert.match(result.stdout, /^local checks: REFUSED scrub: tree failed on tree [0-9a-f]{7}$/m);
    assert.doesNotMatch(result.stdout, /scrub: commits/);
  });

  it('runs its checks below normal priority, as a queued step runs, so a hand push leaves the CPU to the owner (T4064)', () => {
    repo.init().write('tools/scrub/cli.ts', "import { getPriority } from 'node:os';\nconsole.log(`priority ${getPriority()}`);\nprocess.exit(1);\n");
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    const result = repo.run(CLI);
    const priority = Number(/^priority (-?\d+)$/m.exec(result.stdout)?.[1]);
    assert.ok(priority >= constants.priority.PRIORITY_BELOW_NORMAL, result.stdout);
  });

  it('passes a tree that passed earlier without running a check', () => {
    const { head, tree } = commit();
    recordPass(tree, head);
    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^local checks: passed earlier on tree [0-9a-f]{7} \(commit [0-9a-f]{7}, 2026-10-15T10:00:00\.000Z, 1 check\(s\)\)\n$/);
  });

  it('--short runs the short checks, naming the changed specs since the base, and reuses a short record (T3414)', () => {
    const { head: base } = commit();
    repo.write('src/x.ts', 'export const x = 1;\n');
    repo.write('src/x.test.ts', '// x\n');
    repo.write('notes.md', 'n\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'x');
    const head = repo.git('rev-parse', 'HEAD').trim();
    const tree = repo.git('rev-parse', 'HEAD^{tree}').trim();
    const intro = (count: number, since: string): string => `short checks: scrub, commit checks, typecheck and ${count} changed spec(s) since ${since}; required CI runs the whole suite on the pull request`;

    const run = repo.run(CLI, ['--short', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`${intro(1, base)}\n  src/x.test.ts\nFAIL: scrub: tree (exit 1, `), run.stdout);

    repo.write(`.git/local-ci/short/${tree}.json`, JSON.stringify({ tree, commit: head, checks: ['scrub: tree'], passedAt: '2026-10-15T10:00:00.000Z', node: 'v22.0.0' }));
    const reused = repo.run(CLI, ['--short', '--base', 'HEAD']);
    assert.equal(reused.status, 0, reused.stderr);
    const [reusedIntro, ...reusedRest] = reused.stdout.split('\n');
    assert.equal(reusedIntro, intro(0, 'HEAD'));
    assert.match(reusedRest.join('\n'), /^short checks: passed earlier on tree [0-9a-f]{7} \(commit [0-9a-f]{7}, 2026-10-15T10:00:00\.000Z, 1 check\(s\)\)\n$/);

    const full = repo.run(CLI);
    assert.equal(full.status, 1, 'a short record never passes a full proof');
    assert.match(full.stdout, /^FAIL: scrub: tree/);
  });

  it('--light runs the pre-push checks, saying what it leaves to CI, and reuses a light record but no short one (T4344)', () => {
    const { head, tree } = commit();
    const intro = 'pre-push checks: scrub, commit checks, typecheck, build, plugin tests and docs; required CI runs the whole suite, the dist checks and the fresh install on the pull request\n';
    const run = repo.run(CLI, ['--light', '--base', 'HEAD']);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`${intro}FAIL: scrub: tree (exit 1, `), run.stdout);

    repo.write(`.git/local-ci/short/${tree}.json`, JSON.stringify({ tree, commit: head, checks: ['scrub: tree'], passedAt: '2026-10-15T10:00:00.000Z', node: 'v22.0.0' }));
    assert.equal(repo.run(CLI, ['--light', '--base', 'HEAD']).status, 1, 'a short record never passes a light proof');

    repo.write(`.git/local-ci/light/${tree}.json`, JSON.stringify({ tree, commit: head, checks: ['scrub: tree'], passedAt: '2026-10-15T10:00:00.000Z', node: 'v22.0.0' }));
    const reused = repo.run(CLI, ['--light', '--base', 'HEAD']);
    assert.equal(reused.status, 0, reused.stderr);
    assert.match(reused.stdout, /\npre-push checks: passed earlier on tree [0-9a-f]{7} \(commit [0-9a-f]{7}, 2026-10-15T10:00:00\.000Z, 1 check\(s\)\)\n$/);
    assert.equal(repo.run(CLI).status, 1, 'a light record never passes a full proof');
  });

  it('exits 2 when given both --light and --short', () => {
    commit();
    const both = repo.run(CLI, ['--light', '--short']);
    assert.deepEqual([both.status, both.stderr], [2, 'local: --light and --short are two scopes: give one\n']);
  });

  /**
   * Commits a base with a spec of the gate's folders and one outside them that imports a gate file, then the change
   * on top; returns the base commit.
   */
  function gateChange(files: Readonly<Record<string, string>>): string {
    commit();
    repo.write('tools/ship/w.test.ts', '// w\n');
    repo.write('src/z.test.ts', "import { x } from '../tools/ci/x.ts';\n");
    repo.write('tools/release/r.test.ts', "const yml = read('.github/workflows/r.yml');\n");
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'base');
    const base = repo.git('rev-parse', 'HEAD').trim();
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'x');
    return base;
  }

  it("--short adds the build and the gate's specs, not the whole suite, when a changed file is part of the gate itself (T4080 C2, T7839)", () => {
    const base = gateChange({ 'tools/ci/x.ts': 'export const x = 1;\n', 'src/y.ts': 'export const y = 1;\n', 'src/y.test.ts': '// y\n' });

    const run = repo.run(CLI, ['--short', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    // The changed spec, the gate folder's spec and the importer of the changed gate file; the plugin's tests only for a build input.
    assert.ok(run.stdout.startsWith(`short checks: 1 changed file(s) of the gate itself since ${base}, so they add the build and 3 spec(s) of the gate; required CI runs the whole suite on the pull request\n  tools/ci/x.ts\nFAIL: scrub: tree (exit 1, `), run.stdout);
  });

  it("--light adds the gate's specs to its own checks when a changed file is part of the gate itself, as --short does (#1825, T7839)", () => {
    const base = gateChange({ 'tools/ci/x.ts': 'export const x = 1;\n', 'src/y.ts': 'export const y = 1;\n', 'src/y.test.ts': '// y\n' });

    const run = repo.run(CLI, ['--light', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`pre-push checks: 1 changed file(s) of the gate itself since ${base}, so they add the build and 2 spec(s) of the gate; required CI runs the whole suite on the pull request\n  tools/ci/x.ts\nFAIL: scrub: tree (exit 1, `), run.stdout);
  });

  it("runs the specs that read a changed workflow by its path, and the plugin's tests for a package change (T7839)", () => {
    const workflow = gateChange({ '.github/workflows/r.yml': 'on: push\n' });
    const run = repo.run(CLI, ['--short', '--base', workflow]);
    assert.ok(run.stdout.startsWith(`short checks: 1 changed file(s) of the gate itself since ${workflow}, so they add the build and 2 spec(s) of the gate;`), run.stdout);

    repo.remove();
    repo = new TempRepo('local-cli');
    const pkg = gateChange({ 'package.json': '{}\n' });
    const built = repo.run(CLI, ['--short', '--base', pkg]);
    assert.ok(built.stdout.startsWith(`short checks: 1 changed file(s) of the gate itself since ${pkg}, so they add the build, the plugin's tests and 1 spec(s) of the gate;`), built.stdout);
  });

  it('refuses uncommitted changes', () => {
    commit();
    repo.write('b.txt', 'b\n');
    const result = repo.run(CLI);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^local checks: REFUSED the checkout has uncommitted changes \(\?\? b\.txt\)/);
  });

  it('as the pre-push hook, proves each pushed commit and ignores the remote git names', () => {
    const { head, tree } = commit();
    recordPass(tree, head);
    const args = ['--pre-push', 'origin', 'https://example.invalid/repo.git'];
    const pushed = repo.run(CLI, args, {}, `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`);
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.match(pushed.stdout, /^local checks: refs\/heads\/topic \(tree [0-9a-f]{7}\) passed earlier/);

    const toMain = repo.run(CLI, args, {}, `refs/heads/topic ${head} refs/heads/main ${'0'.repeat(40)}\n`);
    assert.deepEqual([toMain.status, toMain.stdout], [1, 'local checks: REFUSED refs/heads/main changes only through a pull request: push a branch of your own and open a pull request from it\n']);

    const empty = repo.run(CLI, args);
    assert.deepEqual([empty.status, empty.stdout], [0, 'local checks: nothing to push\n']);

    const garbled = repo.run(CLI, args, {}, 'refs/heads/main\n');
    assert.deepEqual([garbled.status, garbled.stderr], [2, 'local: pre-push: unexpected line from git: refs/heads/main\n']);
  });

  it('exits 2 on an unknown option and outside a repo', () => {
    const unknown = repo.run(CLI, ['--skip']);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /^local: Unknown option '--skip'/);

    const outside = repo.run(CLI);
    assert.equal(outside.status, 2);
    assert.match(outside.stderr, /^local: git rev-parse --show-toplevel failed: /);
  });
});
