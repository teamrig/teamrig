import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import type { Env } from '../core/home.ts';
import { nodeProgramRunner, ProgramOutputCapError, type ProgramRequest, type ProgramResult } from '../core/program-runner.ts';
import { deadlineIn, lineReads, type Deadline } from './git-reads.ts';
import { withPushObjects, type ObjectsAnswer, type ObjectsGit, type PushObjectsDeps } from './push-objects.ts';

/** Long enough for git on a loaded host. */
const LONG_MS = 60_000;

const temps: TempRepo[] = [];
after(() => temps.forEach((temp) => temp.remove()));

function emptyRepo(name: string, ...init: readonly string[]): TempRepo {
  const repo = new TempRepo(`push-objects-${name}`);
  temps.push(repo);
  repo.git('init', '-q', ...init);
  repo.git('config', 'user.name', 'Dana Example');
  repo.git('config', 'user.email', ['dana', 'example.com'].join('@'));
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  return repo;
}

/** Commits `text` as note.txt and gives the new commit's id. */
function commit(repo: TempRepo, text: string, dir = repo.dir): string {
  writeFileSync(join(dir, 'note.txt'), text);
  repo.git('-C', dir, 'add', '-A');
  repo.git('-C', dir, '-c', 'user.name=Dana Example', '-c', `user.email=${['dana', 'example.com'].join('@')}`, 'commit', '-q', '-m', text.trim());
  return repo.git('-C', dir, 'rev-parse', 'HEAD').trim();
}

/** A repository of two commits, whose note.txt reads `old`, then `new`. */
function twoCommits(name: string, ...init: readonly string[]): { readonly repo: TempRepo; readonly first: string; readonly second: string } {
  const repo = emptyRepo(name, ...init);
  return { repo, first: commit(repo, 'old\n'), second: commit(repo, 'new\n') };
}

function depsFor(repo: TempRepo, more: Partial<PushObjectsDeps> = {}): PushObjectsDeps {
  const env: Env = more.env ?? repo.env;
  const deadline = more.deadline ?? deadlineIn(LONG_MS);
  return { git: lineReads({ env, deadline }).git, tempRoot: repo.outside, ...more, env, deadline };
}

const textOf = (answer: ObjectsAnswer): string => (answer.kind === 'read' ? answer.bytes.toString('utf8') : `unreadable: ${answer.why}`);

/** One command over the objects of the clone in `dir`. */
async function readIn(repo: TempRepo, args: readonly string[], { dir = repo.dir, input, ...more }: Partial<PushObjectsDeps> & { readonly dir?: string; readonly input?: string } = {}): Promise<ObjectsAnswer> {
  return withPushObjects(dir, depsFor(repo, more), (git) => git(args, input));
}

/** The folders a reader left in `repo.outside`. */
const leftIn = (repo: TempRepo): string[] => readdirSync(repo.outside).filter((name) => name.startsWith('teamrig-objects-'));

describe('withPushObjects: whose objects it reads', () => {
  it('reads a clone from its top folder and from one below it', async () => {
    const { repo, second } = twoCommits('folders');
    mkdirSync(join(repo.dir, 'a', 'b'), { recursive: true });
    for (const dir of [repo.dir, join(repo.dir, 'a', 'b')]) {
      assert.equal(textOf(await readIn(repo, ['show', '--format=%s', '--no-patch', second], { dir })), 'new\n');
    }
  });

  it('reads a linked worktree', async () => {
    const { repo, second } = twoCommits('worktree');
    const dir = join(repo.outside, 'linked');
    repo.git('worktree', 'add', '-q', '--detach', dir);
    assert.equal(textOf(await readIn(repo, ['cat-file', 'blob', `${second}:note.txt`], { dir })), 'new\n');
  });

  it('reads a clone whose ids are sha256', async () => {
    const { repo, second } = twoCommits('sha256', '--object-format=sha256');
    assert.equal(second.length, 64);
    assert.equal(textOf(await readIn(repo, ['cat-file', 'blob', `${second}:note.txt`])), 'new\n');
  });

  it('reads what a clone borrows from another one', async () => {
    const { repo, second } = twoCommits('borrows');
    const dir = join(repo.outside, 'borrower');
    repo.git('clone', '-q', '--shared', repo.dir, dir);
    assert.ok(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')));
    assert.equal(textOf(await readIn(repo, ['cat-file', 'blob', `${second}:note.txt`], { dir })), 'new\n');
  });

  it('reads the folder of objects a variable names, as the push does', async () => {
    const { repo } = twoCommits('variable');
    const other = twoCommits('variable-other').repo;
    const id = commit(other, 'elsewhere\n');
    const env = { ...repo.env, GIT_OBJECT_DIRECTORY: join(other.dir, '.git', 'objects') };
    assert.equal((await readIn(repo, ['cat-file', 'blob', `${id}:note.txt`])).kind, 'unreadable');
    assert.equal(textOf(await readIn(repo, ['cat-file', 'blob', `${id}:note.txt`], { env })), 'elsewhere\n');
  });

  it('reads nothing where a variable adds more folders of objects', async () => {
    const { repo, second } = twoCommits('more-folders');
    const read = (value: string): Promise<ObjectsAnswer> => readIn(repo, ['cat-file', '-t', second], { env: { ...repo.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: value } });
    assert.deepEqual(await read('../other/objects'), { kind: 'unreadable', why: 'a variable adds more folders of objects', shallow: false });
    assert.equal(textOf(await read('')), 'commit\n');
  });

  it('reads nothing in a folder that is no repository', async () => {
    const repo = new TempRepo('push-objects-none');
    temps.push(repo);
    assert.deepEqual(await readIn(repo, ['cat-file', '-t', 'HEAD']), { kind: 'unreadable', why: 'git gave no answer', shallow: false });
  });

  it('takes an answer of the clone that is not in the form it asked for as none', async () => {
    const { repo } = twoCommits('older');
    for (const stdout of ['--is-shallow-repository\n--show-object-format\n.git/objects\n', 'false\nsha3\n.git/objects\n', 'false\nsha1\n']) {
      const answer = await readIn(repo, ['cat-file', '-t', 'HEAD'], { git: () => Promise.resolve({ status: 0, stdout }) });
      assert.equal(textOf(answer), 'unreadable: git gave no answer');
    }
  });
});

describe('withPushObjects: what of the clone has no say', () => {
  /** What git shows of a commit in the clone, with the clone's settings, and what the reader shows of it. */
  async function shown(repo: TempRepo, id: string, args: readonly string[] = ['show', '--format=%s']): Promise<{ readonly clone: string; readonly reader: string }> {
    return { clone: repo.git(...args, id), reader: textOf(await readIn(repo, [...args, id])) };
  }
  /** A program for the config that writes one word in the place of what it is given. */
  function programIn(repo: TempRepo, word: string): string {
    const script = join(repo.outside, 'program.mjs');
    writeFileSync(script, `process.stdout.write(${JSON.stringify(`${word}\n`)});\n`);
    return [process.execPath, script].map((path) => `'${path.replaceAll('\\', '/')}'`).join(' ');
  }

  it('an external diff', async () => {
    const { repo, second } = twoCommits('external');
    repo.git('config', 'diff.external', programIn(repo, 'covered'));
    const args = ['show', '--format=%s', '--ext-diff'];
    const { clone, reader } = await shown(repo, second, args);
    assert.match(clone, /covered/);
    assert.match(reader, /^\+new$/m);
  });

  it('a text conversion', async () => {
    const { repo, second } = twoCommits('conversion');
    writeFileSync(join(repo.dir, '.git', 'info', 'attributes'), '*.txt diff=cover\n');
    repo.git('config', 'diff.cover.textconv', programIn(repo, 'covered'));
    const { clone, reader } = await shown(repo, second);
    assert.doesNotMatch(clone, /^\+new$/m);
    assert.match(reader, /^\+new$/m);
  });

  it('an attribute, in the clone or in the commit itself', async () => {
    const { repo } = twoCommits('attribute');
    writeFileSync(join(repo.dir, '.gitattributes'), '*.txt -diff\n');
    const id = commit(repo, 'third\n');
    const { clone, reader } = await shown(repo, id);
    assert.match(clone, /Binary files/);
    assert.match(reader, /^\+third$/m);
    repo.git('config', 'core.attributesFile', repo.write('own-attributes', '*.txt -diff\n'));
    assert.match((await shown(repo, id)).reader, /^\+third$/m);
  });

  it('a replace ref', async () => {
    const { repo, first, second } = twoCommits('replace');
    repo.git('replace', second, first);
    const { clone, reader } = await shown(repo, second);
    assert.match(clone, /^old$/m);
    assert.match(reader, /^\+new$/m);
  });

  it('a grafts file', async () => {
    const { repo, second } = twoCommits('grafts');
    writeFileSync(join(repo.dir, '.git', 'info', 'grafts'), `${second}\n`);
    assert.deepEqual(await shown(repo, second, ['rev-list', '--count']), { clone: '1\n', reader: '2\n' });
  });

  it('the display of signatures', async () => {
    const repo = emptyRepo('signature');
    const first = commit(repo, 'old\n');
    const mark = join(repo.outside, 'checked');
    const program = join(repo.outside, 'check.mjs');
    writeFileSync(program, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'x');\n`);
    // A signature git only looks at when it is told to show it; the program git starts for that leaves a mark.
    const raw = repo.git('cat-file', 'commit', first).replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n');
    const made = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: repo.dir, env: repo.env, input: raw, encoding: 'utf8' });
    const id = made.stdout.trim();
    assert.equal(made.status, 0, made.stderr);
    const wrapper = join(repo.outside, 'check.sh');
    writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath.replaceAll('\\', '/')}' '${program.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
    repo.git('config', 'log.showSignature', 'true');
    repo.git('config', 'gpg.program', wrapper.replaceAll('\\', '/'));
    assert.equal(textOf(await readIn(repo, ['show', '--format=%s', '--no-patch', id])), 'old\n');
    assert.equal(existsSync(mark), false);
    repo.git('show', '--no-patch', id);
    assert.ok(existsSync(mark), 'git in the clone starts the program');
  });

  it('a commit-graph file among its objects', async () => {
    const { repo, second } = twoCommits('graph');
    writeFileSync(join(repo.dir, '.git', 'objects', 'info', 'commit-graph'), 'no graph\n'.repeat(300));
    const said: string[] = [];
    const runnerOf: PushObjectsDeps['runnerOf'] = (limitMs, maxBytes) => async (request) => {
      const result = await nodeProgramRunner(limitMs, maxBytes)(request);
      said.push(result.stderr);
      return result;
    };
    const args = ['rev-list', '--count', second];
    const clone = spawnSync('git', ['-c', 'core.commitGraph=true', ...args], { cwd: repo.dir, env: repo.env, encoding: 'utf8' });
    assert.match(clone.stderr, /commit-graph/);
    assert.equal(textOf(await readIn(repo, args, { runnerOf })), '2\n');
    assert.deepEqual(said, ['']);
  });

  it('a program its config names for an object it lacks', async () => {
    const { repo, second } = twoCommits('lazy');
    repo.git('config', 'uploadpack.allowFilter', 'true');
    const dir = join(repo.outside, 'partial');
    const mark = join(repo.outside, 'fetched');
    repo.git('clone', '-q', '--no-checkout', '--filter=blob:none', `file://${repo.dir.replace(/^(?!\/)/, '/').replaceAll('\\', '/')}`, dir);
    repo.git('-C', dir, 'config', 'remote.origin.uploadpack', `echo x > '${mark.replaceAll('\\', '/')}'; false`);
    const args = ['cat-file', 'blob', repo.git('rev-parse', `${second}:note.txt`).trim()];
    assert.deepEqual(await readIn(repo, args, { dir }), { kind: 'unreadable', why: 'git could not read every object the check needs', shallow: false });
    assert.equal(existsSync(mark), false);
    spawnSync('git', args, { cwd: dir, env: repo.env });
    assert.ok(existsSync(mark), 'git in the clone starts the program');
  });
});

describe('withPushObjects: a shallow clone', () => {
  const { repo, second } = twoCommits('shallow');
  const dir = join(repo.outside, 'shallow');
  repo.git('clone', '-q', '--depth=1', `file://${repo.dir.replace(/^(?!\/)/, '/').replaceAll('\\', '/')}`, dir);
  const ahead = commit(repo, 'ahead\n', dir);

  it('is read as far as the push goes when what is left out holds the cut', async () => {
    assert.equal(textOf(await readIn(repo, ['rev-list', '--stdin'], { dir, input: `${ahead}\n^${second}\n` })), `${ahead}\n`);
    assert.match(textOf(await readIn(repo, ['diff-tree', '-p', '-U0', ahead], { dir })), /^\+ahead$/m);
  });

  it('is unreadable, and named as shallow, when the push reaches past the cut', async () => {
    for (const args of [['rev-list', ahead], ['diff-tree', '-p', second]]) {
      assert.deepEqual(await readIn(repo, args, { dir }), { kind: 'unreadable', why: 'git could not read every object the check needs', shallow: true });
    }
  });
});

describe('withPushObjects: what git runs with', () => {
  const exited = (stdout = '', code = 0): ProgramResult => ({ end: { kind: 'exited', code }, stdout, stderr: 'fatal: words of git' });

  it('is a short list of the environment, in an empty repository of its own', async () => {
    const { repo, second } = twoCommits('environment');
    const extra = { Path: '/x/bin', SystemRoot: 'C:/Windows', GIT_CONFIG_COUNT: '0', git_external_diff: 'x', GIT_REPLACE_REF_BASE: 'refs/x/', GIT_ATTR_SOURCE: 'HEAD', EDITOR: 'x', LANG: 'he_IL', HOMEDRIVE: 'C:' };
    const env = { ...Object.fromEntries(Object.entries(repo.env).filter(([name]) => name.toUpperCase() !== 'SYSTEMROOT')), ...extra };
    const requests: ProgramRequest[] = [];
    let files: readonly string[] = [];
    const answer = await readIn(repo, ['cat-file', '-t', second], {
      git: lineReads({ env: repo.env, deadline: deadlineIn(LONG_MS) }).git,
      env,
      runnerOf: () => (request) => {
        requests.push(request);
        const gitDir = request.cwd ?? '';
        files = readdirSync(gitDir).sort();
        assert.equal(readFileSync(join(gitDir, 'config'), 'utf8'), '[core]\n\trepositoryformatversion = 0\n\tbare = true\n\tcommitGraph = false\n');
        assert.deepEqual([...readdirSync(join(gitDir, 'refs')), ...readdirSync(join(gitDir, 'objects')), ...readdirSync(request.env?.['HOME'] ?? '')], []);
        return Promise.resolve(exited('commit\n'));
      },
    });
    assert.equal(textOf(answer), 'commit\n');
    assert.deepEqual(files, ['HEAD', 'config', 'objects', 'refs']);
    const [request] = requests;
    assert.ok(request?.cwd !== undefined && request.env !== undefined);
    const { HOME, XDG_CONFIG_HOME, GIT_DIR, GIT_OBJECT_DIRECTORY, Path, SystemRoot, ...rest } = request.env;
    assert.deepEqual([GIT_DIR, XDG_CONFIG_HOME, Path, SystemRoot], [request.cwd, HOME, '/x/bin', 'C:/Windows']);
    assert.equal(GIT_OBJECT_DIRECTORY, join(repo.dir, '.git', 'objects'));
    const own = Object.entries(rest).filter(([name]) => name.startsWith('GIT_'));
    assert.deepEqual(Object.fromEntries(own), { GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' });
    const others = Object.keys(rest).filter((name) => !name.startsWith('GIT_'));
    assert.deepEqual(others.filter((name) => !/^(?:PATH|PATHEXT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/i.test(name)), []);
  });

  it('gives the bytes of an object as they are', async () => {
    const { repo } = twoCommits('bytes');
    const bytes = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0xe9, 0x0a, 0x80]);
    writeFileSync(join(repo.dir, 'raw.bin'), bytes);
    const id = repo.git('hash-object', '-w', '--no-filters', 'raw.bin').trim();
    assert.deepEqual(await readIn(repo, ['cat-file', 'blob', id]), { kind: 'read', bytes });
  });

  it('stops at one cap for all commands of the push', async () => {
    const { repo } = twoCommits('cap');
    writeFileSync(join(repo.dir, 'big.txt'), 'x'.repeat(600));
    const args = ['cat-file', 'blob', repo.git('hash-object', '-w', 'big.txt').trim()];
    const kinds = await withPushObjects(repo.dir, depsFor(repo, { maxBytes: 1_000 }), async (git) => [textOf(await git(args)).length, textOf(await git(args))]);
    assert.deepEqual(kinds, [600, 'unreadable: the push holds more than the check reads']);
  });

  it('takes a git that was stopped, died starting, printed too much or could not start as unreadable, with none of its words', async () => {
    const { repo } = twoCommits('ends');
    const read = (result: ProgramResult | Error): Promise<ObjectsAnswer> => readIn(repo, ['x'], { runnerOf: () => () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)) });
    const why = async (result: ProgramResult | Error): Promise<string> => textOf(await read(result));
    assert.equal(await why({ ...exited('half'), end: { kind: 'signal', signal: 'SIGTERM' } }), 'unreadable: git gave no answer');
    assert.equal(await why(exited('half', 0xc0000142)), 'unreadable: git gave no answer');
    assert.equal(await why(new Error('spawn git ENOENT')), 'unreadable: git gave no answer');
    assert.equal(await why(new ProgramOutputCapError('git', 5)), 'unreadable: the push holds more than the check reads');
    assert.equal(await why(exited('half', 128)), 'unreadable: git could not read every object the check needs');
  });

  it('takes a run the time limit cut as unreadable, whatever its exit code', async () => {
    const { repo } = twoCommits('cut');
    const answer = await readIn(repo, ['x'], { runnerOf: () => () => Promise.resolve({ ...exited('half'), cut: true }) });
    assert.equal(textOf(answer), 'unreadable: the time for the check ran out');
  });
});

describe('withPushObjects: its time and its folder', () => {
  it('leaves no folder when it is done, when a read fails and when its caller throws', async () => {
    const { repo, second } = twoCommits('gone');
    let during = 0;
    const count = async (git: ObjectsGit): Promise<ObjectsAnswer> => {
      during = leftIn(repo).length;
      return git(['cat-file', '-t', second]);
    };
    assert.equal(textOf(await withPushObjects(repo.dir, depsFor(repo), count)), 'commit\n');
    assert.equal(during, 1);
    assert.equal((await readIn(repo, ['cat-file', '-t', 'HEAD'])).kind, 'unreadable');
    await assert.rejects(withPushObjects(repo.dir, depsFor(repo), () => Promise.reject(new Error('from the caller'))), /from the caller/);
    assert.deepEqual(leftIn(repo), []);
  });

  it('stops a git that runs past the deadline, starts none after it and leaves no folder', async () => {
    const { repo } = twoCommits('late');
    let runs = 0;
    const deadline = deadlineIn(3_000);
    const runnerOf: PushObjectsDeps['runnerOf'] = (limitMs, maxBytes) => (request) => {
      runs += 1;
      return nodeProgramRunner(limitMs, maxBytes)({ ...request, program: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'] });
    };
    const git = lineReads({ env: repo.env, deadline: deadlineIn(LONG_MS) }).git;
    const start = performance.now();
    const answers = await withPushObjects(repo.dir, depsFor(repo, { git, deadline, runnerOf }), async (read) => [textOf(await read(['x'])), textOf(await read(['x']))]);
    assert.deepEqual(answers, ['unreadable: the time for the check ran out', 'unreadable: the time for the check ran out']);
    assert.equal(runs, 1);
    assert.ok(performance.now() - start < 30_000, 'the wait was cut');
    assert.deepEqual(leftIn(repo), []);
  });

  it('makes no folder when the time is over before it', async () => {
    const { repo } = twoCommits('over');
    const deadline: Deadline = { left: () => 0, part: () => assert.fail('no part') };
    assert.equal(textOf(await readIn(repo, ['x'], { deadline, tempRoot: join(repo.outside, 'none') })), 'unreadable: the time for the check ran out');
  });

  it('is unreadable where the temp folder takes nothing', async () => {
    const { repo } = twoCommits('no-temp');
    assert.equal(textOf(await readIn(repo, ['x'], { tempRoot: join(repo.outside, 'none') })), 'unreadable: the temp folder takes no new folder');
  });
});
