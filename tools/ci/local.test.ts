import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { constants, getPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';
import { CI_WITNESS_SPECS } from './gate-specs.ts';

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

  /** The priority the gate's first check runs at, with `$TEAMRIG_HOST_LOCK` set to `hostLock`, or unset. */
  function checkPriority(hostLock: string | undefined): number {
    repo.init().write('tools/scrub/cli.ts', "import { getPriority } from 'node:os';\nconsole.log(`priority ${getPriority()}`);\nprocess.exit(1);\n");
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    const result = repo.run(CLI, [], { TEAMRIG_HOST_LOCK: hostLock });
    const priority = /^priority (-?\d+)$/m.exec(result.stdout)?.[1];
    assert.ok(priority !== undefined, result.stdout);
    return Number(priority);
  }

  for (const [label, hostLock] of [
    ['no host lock', undefined],
    ['an empty host lock', ''],
  ] as const) {
    it(`runs its checks below normal priority under ${label}, as a queued step runs, so a hand push leaves the CPU to the owner (T4064)`, () => {
      assert.ok(checkPriority(hostLock) >= constants.priority.PRIORITY_BELOW_NORMAL);
    });
  }

  it("keeps the priority it is started at under a queued step, so a blocker's push runs its checks at normal (T7966)", () => {
    assert.equal(checkPriority('id-1'), getPriority());
  });

  it('passes a tree that passed earlier without running a check', () => {
    const { head, tree } = commit();
    recordPass(tree, head);
    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^local checks: passed earlier on tree [0-9a-f]{7} \(commit [0-9a-f]{7}, 2026-10-15T10:00:00\.000Z, 1 check\(s\)\)\n$/);
  });

  it('--short runs only the commit checks, leaving a changed spec to CI, and reuses a short record (T3414, T8077)', () => {
    const { head: base } = commit();
    repo.write('src/x.ts', 'export const x = 1;\n');
    repo.write('src/x.test.ts', '// x\n');
    repo.write('notes.md', 'n\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'x');
    const head = repo.git('rev-parse', 'HEAD').trim();
    const tree = repo.git('rev-parse', 'HEAD^{tree}').trim();
    const intro = 'short checks: scrub and commit checks; required CI runs the typecheck, the build and the whole suite on the pull request';

    const run = repo.run(CLI, ['--short', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`${intro}\nFAIL: scrub: tree (exit 1, `), run.stdout);

    repo.write(`.git/local-ci/short/${tree}.json`, JSON.stringify({ tree, commit: head, checks: ['scrub: tree'], passedAt: '2026-10-15T10:00:00.000Z', node: 'v22.0.0' }));
    const reused = repo.run(CLI, ['--short', '--base', 'HEAD']);
    assert.equal(reused.status, 0, reused.stderr);
    const [reusedIntro, ...reusedRest] = reused.stdout.split('\n');
    assert.equal(reusedIntro, intro);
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

  /** The first line of a short proof of one changed gate file, and the file below it. */
  const shortIntro = (base: string, build: string, path: string): string =>
    `short checks: scrub and commit checks; 1 changed file(s) of the gate itself since ${base} add ${CI_WITNESS_SPECS.length} spec(s) that witness CI itself${build}; required CI runs the typecheck, the build and the whole suite on the pull request\n  ${path}\n`;

  it("--short adds the specs that witness CI itself, and no build or other gate spec, when a changed file is part of the gate (T4080 C2, T8077)", () => {
    const base = gateChange({ 'tools/ci/x.ts': 'export const x = 1;\n', 'src/y.ts': 'export const y = 1;\n', 'src/y.test.ts': '// y\n' });

    const run = repo.run(CLI, ['--short', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`${shortIntro(base, '', 'tools/ci/x.ts')}FAIL: scrub: tree (exit 1, `), run.stdout);
  });

  it("--light adds the gate's specs to its own checks when a changed file is part of the gate itself (#1825, T7839)", () => {
    const base = gateChange({ 'tools/ci/x.ts': 'export const x = 1;\n', 'src/y.ts': 'export const y = 1;\n', 'src/y.test.ts': '// y\n' });

    const run = repo.run(CLI, ['--light', '--base', base]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stdout.startsWith(`pre-push checks: 1 changed file(s) of the gate itself since ${base}, so they add 2 spec(s) of the gate; required CI runs the whole suite on the pull request\n  tools/ci/x.ts\nFAIL: scrub: tree (exit 1, `), run.stdout);
  });

  it("--light runs the specs that read a changed workflow by its path, and --short the build and the plugin's tests for a package change (T7839)", () => {
    const workflow = gateChange({ '.github/workflows/r.yml': 'on: push\n' });
    const run = repo.run(CLI, ['--light', '--base', workflow]);
    assert.ok(run.stdout.startsWith(`pre-push checks: 1 changed file(s) of the gate itself since ${workflow}, so they add 2 spec(s) of the gate;`), run.stdout);

    repo.remove();
    repo = new TempRepo('local-cli');
    const pkg = gateChange({ 'package.json': '{}\n' });
    const built = repo.run(CLI, ['--short', '--base', pkg]);
    assert.ok(built.stdout.startsWith(shortIntro(pkg, ", the build and the plugin's tests", 'package.json')), built.stdout);
  });

  it('refuses uncommitted changes', () => {
    commit();
    repo.write('b.txt', 'b\n');
    const result = repo.run(CLI);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^local checks: REFUSED the checkout has uncommitted changes \(\?\? b\.txt\)/);
  });

  /** A stand-in for the scrub CLI: prints how it was called and passes, but for a tree scan, which fails. */
  const SCRUB_STUB = "const args = process.argv.slice(2);\nconsole.log(args.join(' '));\nprocess.exit(args.includes('--tree') || process.env.SCAN_FAILS === '1' ? 1 : 0);\n";

  it('as the pre-push hook, scans each pushed commit against the remote git names, then proves it', () => {
    repo.init().write('tools/scrub/cli.ts', SCRUB_STUB);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    const head = repo.git('rev-parse', 'HEAD').trim();
    recordPass(repo.git('rev-parse', 'HEAD^{tree}').trim(), head);
    const args = ['--pre-push', 'origin', 'https://example.invalid/repo.git'];
    const pushed = repo.run(CLI, args, {}, `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`);
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.match(pushed.stdout, /^pass: scrub: pushed [0-9a-f]{7} \(\d+s\)\nlocal checks: refs\/heads\/topic \(tree [0-9a-f]{7}\) passed earlier/);

    const found = repo.run(CLI, args, { SCAN_FAILS: '1' }, `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`);
    assert.equal(found.status, 1, 'a pass record of the tree never skips the scan of its commits');
    assert.match(found.stdout, new RegExp(`^--pushed ${head} --remote origin$`, 'm'));

    const unnamed = repo.run(CLI, ['--pre-push']);
    assert.deepEqual([unnamed.status, unnamed.stderr], [2, "local: --pre-push needs the remote's name, as git gives it to the hook\n"]);

    const toMain = repo.run(CLI, args, {}, `refs/heads/topic ${head} refs/heads/main ${'0'.repeat(40)}\n`);
    assert.deepEqual([toMain.status, toMain.stdout], [1, 'local checks: REFUSED refs/heads/main changes only through a pull request: push a branch of your own and open a pull request from it\n']);

    const empty = repo.run(CLI, args);
    assert.deepEqual([empty.status, empty.stdout], [0, 'local checks: nothing to push\n']);

    const garbled = repo.run(CLI, args, {}, 'refs/heads/main\n');
    assert.deepEqual([garbled.status, garbled.stderr], [2, 'local: pre-push: unexpected line from git: refs/heads/main\n']);
  });

  it('as the pre-push hook, leaves the scans the pushed one covers out of a short proof, and keeps them in a full one (T8107)', () => {
    repo.init().write('tools/scrub/cli.ts', SCRUB_STUB);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    const head = repo.git('rev-parse', 'HEAD').trim();
    const line = `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`;
    const short = repo.run(CLI, ['--pre-push', '--base', 'HEAD', 'origin', 'https://github.com/teamrig/teamrig.git'], {}, line);
    assert.match(short.stdout, /^pass: scrub: pushed .*\nFAIL: DCO /m, short.stdout + short.stderr);
    const full = repo.run(CLI, ['--pre-push', 'origin', 'https://example.invalid/repo.git'], {}, line);
    assert.match(full.stdout, /^pass: scrub: pushed .*\nFAIL: scrub: tree /m, full.stdout + full.stderr);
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
