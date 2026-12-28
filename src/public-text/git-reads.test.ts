import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { nodeProgramRunner, ProgramOutputCapError, type ProgramRequest, type ProgramResult, type ProgramRunner } from '../core/program-runner.ts';
import { pushRemoteOf } from '../push-guard/mirror-remote.ts';
import { repoStateWith } from '../push-guard/git.ts';
import { deadlineIn, lineLimitMs, lineReads, type LineReads } from './git-reads.ts';

const DIR = '/w/app';
const NO_ANSWER = { status: null, stdout: '' };
/** Long enough for git on a loaded host. */
const LONG_MS = 60_000;

const exited = (code: number, stdout = '', stderr = ''): ProgramResult => ({ end: { kind: 'exited', code }, stdout, stderr });

interface FakeGit {
  readonly reads: LineReads;
  /** Each run git was asked for, in order. */
  readonly runs: ProgramRequest[];
  /** The limit each run was given. */
  readonly limits: number[];
}

/** Reads over a git that answers by its words after the hardening ones. */
function fakeGit(answer: (words: string) => ProgramResult | Error, more: { readonly env?: Readonly<Record<string, string>>; readonly left?: () => number; readonly platform?: typeof process.platform } = {}): FakeGit {
  const runs: ProgramRequest[] = [];
  const limits: number[] = [];
  const runnerOf = (limitMs: number): ProgramRunner => (request) => {
    limits.push(limitMs);
    runs.push(request);
    const said = answer(request.args.slice(2).join(' '));
    return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
  };
  const left = more.left ?? ((): number => 1_000);
  return { runs, limits, reads: lineReads({ env: more.env ?? {}, deadline: { left, part: () => ({ left, part: () => assert.fail('one part') }) }, platform: more.platform ?? 'linux', runnerOf }) };
}

const wordsOf = ({ runs }: FakeGit): string[] => runs.map(({ args }) => args.slice(2).join(' '));

/** A git whose clone has this config, as `git config -z --list` writes it, and that says `version` of itself. */
const cloneWith = (config: string, version = 'git version 2.50.1') => (words: string): ProgramResult =>
  words === 'config -z --list' ? exited(0, config) : words === 'version' ? exited(0, `${version}\n`) : exited(0, `answer to ${words}`);

describe('lineLimitMs', () => {
  it('is 6 s, or half of what the guards may take when that is less, stretched as other limits are', () => {
    assert.equal(lineLimitMs(90, {}), 6_000);
    assert.equal(lineLimitMs(12, {}), 6_000);
    assert.equal(lineLimitMs(5, {}), 2_500);
    assert.equal(lineLimitMs(5, { TEAMRIG_TIME_SCALE: '4' }), 10_000);
  });
});

describe('deadlineIn', () => {
  it('counts down from its start and never below zero', () => {
    let now = 100;
    const deadline = deadlineIn(1_000, () => now);
    assert.equal(deadline.left(), 1_000);
    now = 700;
    assert.equal(deadline.left(), 400);
    now = 5_000;
    assert.equal(deadline.left(), 0);
  });

  it('gives a step a part of the time left, which ends before the whole does', () => {
    let now = 0;
    const deadline = deadlineIn(1_000, () => now);
    now = 200;
    const step = deadline.part(0.5);
    assert.equal(step.left(), 400);
    now = 600;
    assert.deepEqual([step.left(), deadline.left()], [0, 400]);
  });
});

describe('lineReads: each run', () => {
  it('gives git the time left of the one deadline', async () => {
    let left = 900;
    const git = fakeGit(cloneWith(''), { left: () => left });
    await git.reads.git(DIR, ['one']);
    left = 299.5;
    await git.reads.git(DIR, ['two']);
    assert.deepEqual(git.limits, [900, 900, 300]);
  });

  it('starts no git once the deadline has passed', async () => {
    const git = fakeGit(cloneWith(''), { left: () => 0 });
    assert.deepEqual(await git.reads.git(DIR, ['one']), NO_ANSWER);
    const repo = await git.reads.repoIn([DIR]);
    assert.equal(repo.branch(DIR).ok, false);
    assert.equal(repo.config(DIR, 'remote.pushDefault').kind, 'unreadable');
    assert.deepEqual(git.runs, []);
  });

  it('keeps the environment the push will have, with prompts, lazy fetches, replaced objects and the index monitor off, and no other file for git config', async () => {
    const own = { PATH: '/bin', GIT_DIR: '/w/other/.git', GIT_CONFIG_GLOBAL: '/w/global', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.pushDefault', GIT_CONFIG_VALUE_0: 'fork' };
    const git = fakeGit(cloneWith(''), {
      env: { ...own, git_terminal_prompt: '1', GIT_ASKPASS: '/opt/ask', Git_No_Lazy_Fetch: '0', Git_No_Replace_Objects: '0', GIT_CONFIG: '/w/else', Git_Config: '/w/else' },
    });
    await git.reads.git(DIR, ['one']);
    assert.equal(git.runs.length, 2);
    for (const { program, args, env, cwd } of git.runs) {
      assert.deepEqual([program, cwd, args.slice(0, 2)], ['git', DIR, ['-c', 'core.fsmonitor=false']]);
      assert.deepEqual(env, { ...own, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' });
    }
  });

  it("hands on git's own exit code and what it printed, never its error text", async () => {
    const git = fakeGit((words) => (words === 'one' ? exited(128, 'out', 'fatal: a secret address') : cloneWith('')(words)));
    assert.deepEqual(await git.reads.git(DIR, ['one']), { status: 128, stdout: 'out' });
  });

  it('gives a query its input', async () => {
    const git = fakeGit(cloneWith(''));
    await git.reads.git(DIR, ['cat-file', '--batch-check'], 'abc\n');
    assert.deepEqual(git.runs.map(({ input }) => input), [undefined, 'abc\n']);
  });

  it('takes a run that was stopped, could not start, died starting or printed too much as no answer', async () => {
    for (const end of [{ ...exited(0, 'half'), end: { kind: 'signal', signal: 'SIGTERM' } } as const, exited(0xc0000142, 'half'), new Error('spawn git ENOENT'), new ProgramOutputCapError('git', 5)]) {
      const git = fakeGit((words) => (words === 'one' ? end : cloneWith('')(words)));
      assert.deepEqual(await git.reads.git(DIR, ['one']), NO_ANSWER);
    }
  });

  it('takes a run the time limit cut as no answer, whatever its exit code', async () => {
    const git = fakeGit((words) => (words === 'one' ? { ...exited(0, 'half'), cut: true } : cloneWith('')(words)));
    assert.deepEqual(await git.reads.git(DIR, ['one']), NO_ANSWER);
  });

  it("asks nothing in a folder off this host's drives", async () => {
    const git = fakeGit(cloneWith(''), { platform: 'win32' });
    assert.deepEqual(await git.reads.git('//server/share/app', ['one']), NO_ANSWER);
    assert.equal((await git.reads.repoIn(['//server/share/app'])).branch('//server/share/app').ok, false);
    assert.deepEqual(git.runs, []);
  });
});

describe('lineReads: a clone that may lack objects', () => {
  const PARTIAL = 'remote.origin.promisor\ntrue\0';

  it('asks for the version only there, once for the line', async () => {
    const whole = fakeGit(cloneWith('remote.origin.url\n../far\0'));
    await whole.reads.git(DIR, ['one']);
    assert.deepEqual(wordsOf(whole), ['config -z --list', 'one']);
    const partial = fakeGit(cloneWith(PARTIAL));
    assert.equal((await partial.reads.git(DIR, ['one'])).status, 0);
    await Promise.all([partial.reads.git(DIR, ['two']), partial.reads.git('/w/other', ['three'])]);
    assert.equal(wordsOf(partial).filter((words) => words === 'version').length, 1);
  });

  it('is read by a git that knows how not to fetch, and by no other', async () => {
    for (const [version, reads] of [
      ['git version 2.45.0', true],
      ['git version 2.51.0.windows.1', true],
      ['git version 3.0.0', true],
      ['git version 2.39.5 (Apple Git-154)', true],
      ['git version 2.44.1', true],
      ['git version 2.44.0', false],
      ['git version 2.43.3', false],
      ['git version 2.39.3', false],
      ['git version 2.38.9', false],
      ['git version 1.99.9', false],
      ['some other words', false],
    ] as const) {
      const git = fakeGit(cloneWith(PARTIAL, version));
      assert.equal((await git.reads.git(DIR, ['one'])).status === 0, reads, version);
      assert.equal((await git.reads.repoIn([DIR])).branch(DIR).ok, reads, version);
      assert.equal(wordsOf(git).includes('one'), reads, version);
    }
  });

  it('knows such a clone by each key that marks one', async () => {
    for (const key of ['extensions.partialclone\norigin', 'remote.a.b.promisor', 'remote.origin.partialclonefilter\nblob:none']) {
      const git = fakeGit(cloneWith(`core.bare\nfalse\0${key}\0`, 'git version 2.40.0'));
      assert.deepEqual(await git.reads.git(DIR, ['one']), NO_ANSWER, key);
    }
  });

  it('reads nothing where git could not list the config, as the clone may then be one', async () => {
    const git = fakeGit((words) => (words === 'config -z --list' ? exited(128) : exited(0, 'out')));
    assert.deepEqual(await git.reads.git(DIR, ['one']), NO_ANSWER);
    assert.deepEqual(wordsOf(git), ['config -z --list']);
  });
});

describe('lineReads: branch and config', () => {
  it('answers from one read of each folder, however often it is asked', async () => {
    const git = fakeGit((words) => (words === 'symbolic-ref -q HEAD' ? exited(0, 'refs/heads/feature/a\n') : cloneWith('remote.pushdefault\none\0remote.pushdefault\ntwo\0remote.Up.x.url\nhere\0push.followtags\0')(words)));
    const repo = await git.reads.repoIn([DIR, DIR, undefined]);
    assert.deepEqual(repo.branch(DIR), { ok: true, value: 'feature/a' });
    assert.deepEqual(repo.config(DIR, 'remote.pushDefault'), { kind: 'set', value: 'two' });
    assert.deepEqual(repo.config(DIR, 'REMOTE.Up.x.URL'), { kind: 'set', value: 'here' });
    assert.deepEqual(repo.config(DIR, 'remote.up.x.url'), { kind: 'unset' });
    assert.deepEqual(repo.config(DIR, 'push.followTags'), { kind: 'set', value: '' });
    assert.deepEqual(wordsOf(git), ['config -z --list', 'symbolic-ref -q HEAD']);
  });

  it('gives no answer for a folder it was not told of, nor for a branch git did not answer', async () => {
    const git = fakeGit((words) => (words === 'symbolic-ref -q HEAD' ? new Error('spawn') : cloneWith('')(words)));
    const repo = await git.reads.repoIn([DIR]);
    assert.equal(repo.branch(DIR).ok, false);
    assert.equal(repo.branch('/w/other').ok, false);
    assert.equal(repo.config('/w/other', 'remote.pushDefault').kind, 'unreadable');
  });
});

describe('lineReads with git itself', () => {
  const repo = new TempRepo('git-reads').init();
  after(() => repo.remove());
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  repo.write('note.txt', 'text\n');
  repo.git('add', 'note.txt');
  repo.git('commit', '-q', '-m', 'one');
  const real = (env: Readonly<Record<string, string>> = repo.env, limitMs = LONG_MS): LineReads => lineReads({ env, deadline: deadlineIn(limitMs) });

  it('picks the remote of a bare push as the push guard does', async () => {
    const guard = repoStateWith((dir, args) => {
      assert.equal(dir, repo.dir);
      return { stderr: '', ...gitIn(args) };
    });
    const gitIn = (args: readonly string[]): { status: number; stdout: string } => {
      try {
        return { status: 0, stdout: repo.git(...args) };
      } catch {
        return { status: 1, stdout: '' };
      }
    };
    const steps: readonly (readonly string[])[] = [
      [],
      ['config', 'remote.origin.url', '../far'],
      ['config', 'branch.main.remote', 'up'],
      ['config', 'remote.pushDefault', 'fork'],
      ['config', 'branch.main.pushRemote', 'mine'],
      ['checkout', '-q', '--detach'],
    ];
    const names: (string | undefined)[] = [];
    for (const step of steps) {
      if (step.length > 0) {
        repo.git(...step);
      }
      const read = await real().repoIn([repo.dir]);
      const [branch, own] = [read.branch(repo.dir), guard.branch(repo.dir)];
      assert.deepEqual(branch, own);
      assert.ok(branch.ok);
      const picked = pushRemoteOf(read, repo.dir, branch.value);
      assert.deepEqual(picked, pushRemoteOf(guard, repo.dir, branch.value));
      names.push(picked.kind === 'name' ? picked.name : undefined);
    }
    assert.deepEqual(names, [undefined, 'origin', 'up', 'fork', 'mine', 'fork']);
    repo.git('checkout', '-q', 'main');
  });

  it('names the branch in full where a tag has the same name', async () => {
    repo.git('tag', 'main');
    assert.deepEqual((await real().repoIn([repo.dir])).branch(repo.dir), { ok: true, value: 'main' });
    repo.git('tag', '-d', 'main');
  });

  it('sees the config a variable gives, as the push will', async () => {
    const env = { ...repo.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.pushDefault', GIT_CONFIG_VALUE_0: 'given' };
    const read = await real(env).repoIn([repo.dir]);
    assert.deepEqual(read.config(repo.dir, 'remote.pushDefault'), { kind: 'set', value: 'given' });
  });

  it("reads the clone's own config where a variable names another file for git config alone", async () => {
    repo.git('config', 'remote.pushDefault', 'own');
    const other = join(repo.outside, 'other-config');
    writeFileSync(other, '[remote]\n\tpushDefault = other\n');
    const env = { ...repo.env, GIT_CONFIG: other };
    const read = await real(env).repoIn([repo.dir]);
    assert.deepEqual(read.config(repo.dir, 'remote.pushDefault'), { kind: 'set', value: 'own' });
    // git config itself goes by the variable: else the read above proves nothing.
    const { stdout } = await nodeProgramRunner(LONG_MS)({ program: 'git', args: ['config', 'remote.pushDefault'], cwd: repo.dir, env });
    assert.equal(stdout, 'other\n');
  });

  it('reads a replaced commit as it is, which is what a push sends', async () => {
    const own = repo.git('rev-parse', 'HEAD').trim();
    const other = repo.git('commit-tree', '-m', 'other words', 'HEAD^{tree}').trim();
    repo.git('replace', own, other);
    const words = ['log', '-1', '--format=%s', own];
    assert.deepEqual(await real().git(repo.dir, words), { status: 0, stdout: 'one\n' });
    // Without the setting git follows the replacement: else the read above proves nothing.
    assert.equal(repo.git(...words), 'other words\n');
    repo.git('replace', '-d', own);
  });

  it('gives no answer in a folder that does not exist', async () => {
    assert.deepEqual(await real().git(join(repo.outside, 'none'), ['rev-parse', 'HEAD']), NO_ANSWER);
  });

  it('ends a git that runs past the deadline, and answers at once after it', async () => {
    const waits = lineReads({
      env: repo.env,
      deadline: deadlineIn(1_500),
      runnerOf: (limitMs) => (request) =>
        nodeProgramRunner(limitMs)(request.args.includes('wait') ? { ...request, program: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'] } : request),
    });
    const start = performance.now();
    assert.deepEqual(await waits.git(repo.dir, ['wait']), NO_ANSWER);
    assert.ok(performance.now() - start < 30_000, 'the wait was cut');
    assert.deepEqual(await waits.git(repo.dir, ['rev-parse', 'HEAD']), NO_ANSWER);
  });

  it('fetches no object the clone lacks', async () => {
    repo.git('config', 'uploadpack.allowFilter', 'true');
    const partial = join(repo.outside, 'partial');
    repo.git('clone', '-q', '--no-checkout', '--filter=blob:none', `file://${repo.dir.replace(/^(?!\/)/, '/').replaceAll('\\', '/')}`, partial);
    const blob = repo.git('rev-parse', 'HEAD:note.txt').trim();
    const check = ['cat-file', '--batch-check=%(objectname)'];
    const missing = { status: 0, stdout: `${blob} missing\n` };
    assert.deepEqual(await real().git(partial, check, `${blob}\n`), missing);
    assert.deepEqual(await real().git(partial, check, `${blob}\n`), missing, 'the first read left it missing');
    // The remote would have answered: else the reads above prove nothing.
    const { stdout } = await nodeProgramRunner(LONG_MS)({ program: 'git', args: check, cwd: partial, env: repo.env, input: `${blob}\n` });
    assert.equal(stdout, `${blob}\n`);
  });
});
