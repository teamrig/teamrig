import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { deadlineIn, lineReads } from './git-reads.ts';
import { shownAlready } from './listing.ts';
import type { PushObjectsDeps } from './push-objects.ts';
import { pushTexts, type PushTexts } from './push-text.ts';

/** Long enough for git on a loaded host. */
const LONG_MS = 60_000;
const UNEVEN = 'git gave an answer the check could not read to its end';

const temps: TempRepo[] = [];
after(() => temps.forEach((temp) => temp.remove()));

type Files = Readonly<Record<string, string | Buffer | null>>;

function newRepo(name: string, files: Files = {}): TempRepo {
  const repo = new TempRepo(`push-lines-${name}`).init();
  temps.push(repo);
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  commit(repo, files);
  return repo;
}

/** Writes `files`, null for one to delete, and stages all. */
function stage(repo: TempRepo, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      repo.git('rm', '-q', '-f', '--', path);
    } else {
      mkdirSync(join(repo.dir, path, '..'), { recursive: true });
      writeFileSync(join(repo.dir, path), content);
      repo.git('add', '--', path);
    }
  }
}

const headOf = (repo: TempRepo): string => repo.git('rev-parse', 'HEAD').trim();

function commit(repo: TempRepo, files: Files, message = 'step'): string {
  stage(repo, files);
  repo.git('commit', '-q', '--allow-empty', '-m', message);
  return headOf(repo);
}

/** Stores a commit of one file by git's own index, for a kind or a name of file that not every system can write. */
function stored(repo: TempRepo, parents: readonly string[], mode: string, path: string | Buffer, content: string): string {
  const run = (args: readonly string[], input: string | Buffer): string => {
    const { status, stdout, stderr } = spawnSync('git', ['-c', 'core.protectNTFS=false', ...args], { cwd: repo.dir, env: { ...repo.env, GIT_INDEX_FILE: join(repo.outside, 'index') }, input });
    assert.equal(status, 0, String(stderr));
    return String(stdout).trim();
  };
  run(['read-tree', '--empty'], '');
  const id = run(['hash-object', '-w', '--stdin'], content);
  run(['update-index', '-z', '--index-info'], Buffer.concat([Buffer.from(`${mode} ${id}\t`), Buffer.from(path), Buffer.from('\0')]));
  return run(['commit-tree', '-m', 'stored', ...parents.flatMap((parent) => ['-p', parent]), run(['write-tree'], '')], '');
}

/** Merges a branch that changes `theirs` into one that changes `ours`, with `result` as the merge's own files. */
function merged(repo: TempRepo, ours: Files, theirs: Files, result: Files): string {
  repo.git('checkout', '-q', '-b', 'side');
  commit(repo, theirs);
  repo.git('checkout', '-q', 'main');
  commit(repo, ours);
  // Any conflict is settled by `result`.
  spawnSync('git', ['merge', '-q', '--no-commit', '--no-ff', 'side'], { cwd: repo.dir, env: repo.env });
  return commit(repo, result, 'merge');
}

type Runner = PushObjectsDeps['runnerOf'];

function read(repo: TempRepo, id: string, shown: readonly string[], runnerOf: Runner = nodeProgramRunner, maxBytes?: number): Promise<PushTexts> {
  const deadline = deadlineIn(LONG_MS);
  const deps: PushObjectsDeps = { git: lineReads({ env: repo.env, deadline }).git, env: repo.env, deadline, tempRoot: repo.outside, runnerOf, ...(maxBytes === undefined ? {} : { maxBytes }) };
  return pushTexts([{ dst: 'refs/heads/topic', id, only: undefined }], shown, repo.dir, deps);
}

/** The paths and file texts that pushing `id` adds to `shown`. */
async function added(repo: TempRepo, id: string, shown: readonly string[], runnerOf?: Runner, maxBytes?: number): Promise<{ readonly paths: readonly string[]; readonly files: readonly string[] }> {
  const answer = await read(repo, id, shown, runnerOf, maxBytes);
  assert.equal(answer.kind, 'read', answer.kind === 'unreadable' ? answer.why : undefined);
  const texts = answer.kind === 'read' ? answer.texts : [];
  const of = (kind: string): string[] => texts.filter(({ where }) => where === kind).map(({ text }) => text);
  return { paths: of('path'), files: of('file') };
}
/** The same for the last commit alone. */
const lastAdded = (repo: TempRepo, runnerOf?: Runner, maxBytes?: number): ReturnType<typeof added> => added(repo, headOf(repo), repo.git('rev-parse', 'HEAD^@').trim().split('\n'), runnerOf, maxBytes);
const whyOf = (answer: PushTexts): string => (answer.kind === 'read' ? 'read' : answer.why);
const wide = (text: string): Buffer => Buffer.from(`\ufeff${text}`, 'utf16le');

describe('pushTexts: the lines of plain commits', () => {
  it('gives the added lines of each hunk as one text, and none that stay or go', async () => {
    const repo = newRepo('hunks', { 'a.txt': 'one\ntwo\nthree\nfour\nfive\nsix\n' });
    commit(repo, { 'a.txt': 'ONE\nTWO\nthree\nfour\nfive\n6\n' });
    assert.deepEqual(await lastAdded(repo), { paths: [], files: ['ONE\nTWO', '6'] });
  });

  it('reads the first commit of all', async () => {
    const repo = newRepo('root', { 'a.txt': 'one\n' });
    assert.deepEqual(await added(repo, headOf(repo), []), { paths: ['a.txt'], files: ['one'] });
  });

  it("reads lines that look like git's own as the text they are", async () => {
    const repo = newRepo('looks', { 'a.txt': '-- old\n' });
    const text = `++ b/a.txt\n@@ -1 +1 @@\ndiff --git a/x b/x\n\\ No newline\nend\n${'a'.repeat(40)}`;
    commit(repo, { 'a.txt': `${text}\n` });
    assert.deepEqual((await lastAdded(repo)).files, [text]);
  });

  it('never reads the line git shows after the second mark of a hunk', async () => {
    const repo = newRepo('context', { 'a.txt': 'function words()\n  one\n  two\n' });
    commit(repo, { 'a.txt': 'function words()\n  one\n  2\n' });
    assert.deepEqual((await lastAdded(repo)).files, ['  2']);
  });

  it('reads a last line without a line break, and nothing of what git says about it', async () => {
    const repo = newRepo('no-break', { 'a.txt': 'one' });
    commit(repo, { 'a.txt': 'two', 'b.txt': 'three' });
    assert.deepEqual(await lastAdded(repo), { paths: ['b.txt'], files: ['two', 'three'] });
  });

  it('gives the path of a new file and a renamed one as it is, not of one changed or deleted', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}\n`).join('');
    const repo = newRepo('paths', { 'old.txt': lines, 'same.txt': 'a\n', 'gone.txt': 'b\n', 'moved.txt': `${lines}more\n` });
    commit(repo, { 'old.txt': null, 'moved.txt': null, 'gone.txt': null, 'dir/new é.txt': `${lines}one more\n`, 'moved as it was.txt': `${lines}more\n`, 'same.txt': 'c\n', empty: '' });
    const { paths, files } = await lastAdded(repo);
    assert.deepEqual([...paths].sort(), ['dir/new é.txt', 'empty', 'moved as it was.txt']);
    assert.deepEqual([...files].sort(), ['c', 'one more']);
  });

  it('gives only the path of a submodule, and nothing for a new mode', async () => {
    const repo = newRepo('modes', { 'a.sh': 'one\n' });
    repo.git('update-index', '--add', '--cacheinfo', `160000,${headOf(repo)},vendor/lib`);
    repo.git('update-index', '--chmod=+x', 'a.sh');
    chmodSync(join(repo.dir, 'a.sh'), 0o755);
    repo.git('commit', '-q', '-m', 'modes');
    assert.deepEqual(await lastAdded(repo), { paths: ['vendor/lib'], files: [] });
  });

  it('reads what a symbolic link names, also where it was a file', async () => {
    const repo = newRepo('links');
    const file = stored(repo, [], '100644', 'a.txt', 'one\n');
    const link = stored(repo, [file], '120000', 'a.txt', 'some/target');
    assert.deepEqual(await added(repo, link, [file]), { paths: [], files: ['some/target'] });
    assert.deepEqual(await added(repo, link, []), { paths: ['a.txt'], files: ['some/target', 'one'] });
  });

  it('keeps commits with no change in the count of those it read', async () => {
    const repo = newRepo('empty', { 'a.txt': 'one\n' });
    const first = headOf(repo);
    commit(repo, {});
    commit(repo, { 'a.txt': 'two\n' });
    commit(repo, {});
    assert.deepEqual((await added(repo, headOf(repo), [first])).files, ['two']);
  });
});

describe('pushTexts: files that are not UTF-8', () => {
  it('decodes UTF-16 by its mark, and gives the lines the file did not have', async () => {
    const repo = newRepo('wide', { 'a.txt': wide('one\ntwo\nthree\n'), 'b.txt': 'one\ntwo\n' });
    commit(repo, { 'a.txt': wide('one\n2\nthree\nfour\nfive\n'), 'b.txt': wide('one\n2\n'), 'c.txt': wide('new words\n').swap16() });
    assert.deepEqual((await lastAdded(repo)).files, ['2', 'four\nfive', '2', 'new words']);
  });

  it('takes a file with NUL bytes as no text, and still gives its path', async () => {
    const repo = newRepo('nul', { 'a.bin': 'one\n\0\n' });
    commit(repo, { 'a.bin': 'two\0words\n\0\n', 'b.bin': 'three\0\n', 'c.txt': 'text\n' });
    assert.deepEqual(await lastAdded(repo), { paths: ['b.bin', 'c.txt'], files: ['text'] });
  });
});

describe('pushTexts: files that need care', () => {
  it('reads a new file with NUL bytes once, not again for what it is', async () => {
    const repo = newRepo('nul-once', { 'a.txt': 'one\n' });
    commit(repo, { 'b.bin': `\0${'x'.repeat(100_000)}\n` });
    // Room for the file once, with all that git writes around it, and not twice.
    assert.deepEqual(await lastAdded(repo, undefined, 150_000), { paths: ['b.bin'], files: [] });
  });

  it('gives the words of a note', async () => {
    const repo = newRepo('note', { 'a.txt': 'one\n' });
    repo.git('notes', 'add', '-m', 'the words of the note');
    const { files } = await added(repo, repo.git('rev-parse', 'refs/notes/commits').trim(), [headOf(repo)]);
    assert.deepEqual(files, ['the words of the note']);
  });

  it('gives a path with a line break and a tab as it is, and reads the lines of its file', async () => {
    const repo = newRepo('odd-path');
    const name = 'a\tb\n@@ c.txt';
    const first = stored(repo, [], '100644', name, 'one\n');
    const second = stored(repo, [first], '100644', name, 'one\ntwo\n');
    assert.deepEqual(await added(repo, second, []), { paths: [name], files: ['two', 'one'] });
  });
});

describe('pushTexts: merges', () => {
  const base = 'a\nb\nc\nd\ne\n';

  it('gives only the lines that no parent has', async () => {
    const repo = newRepo('merge', { 'a.txt': base });
    merged(repo, { 'a.txt': `OURS\n${base}`, 'ours.txt': 'o\n' }, { 'a.txt': `${base}THEIRS\n`, 'theirs.txt': 't\n' }, { 'a.txt': 'OURS\na\nb\nBOTH\nc\nd\ne\nTHEIRS\n', 'only.txt': 'here\n' });
    assert.deepEqual(await lastAdded(repo), { paths: ['only.txt'], files: ['BOTH', 'here'] });
  });

  it('gives nothing for a clean merge', async () => {
    const repo = newRepo('clean', { 'a.txt': base });
    merged(repo, { 'a.txt': `OURS\n${base}` }, { 'a.txt': `${base}THEIRS\n` }, {});
    assert.deepEqual(await lastAdded(repo), { paths: [], files: [] });
  });

  it('gives nothing for a line both sides of a merge took out', async () => {
    const repo = newRepo('taken-out', { 'a.txt': base });
    merged(repo, { 'a.txt': 'a\nb\nc\nd\ne\nf\n' }, { 'a.txt': 'z\na\nb\nc\nd\ne\n' }, { 'a.txt': 'z\na\nc\ne\nf\n' });
    assert.deepEqual((await lastAdded(repo)).files, []);
  });

  it('counts a line by its number where git calls the file binary for a parent', async () => {
    const repo = newRepo('was-binary', { 'a [1].txt': 'x\0\na\nb\n' });
    merged(repo, { 'a [1].txt': 'x\0\na\nb\nOURS\n' }, { 'a [1].txt': 'x\0\nTHEIRS\na\nb\n' }, { 'a [1].txt': 'THEIRS\na\nMERGE\nb\nOURS\n' });
    assert.deepEqual((await lastAdded(repo)).files, ['MERGE']);
  });

  it('gives nothing for a merged file with NUL bytes, and the lines no parent has of a UTF-16 one', async () => {
    const repo = newRepo('merge-wide', { 'a.txt': wide(base), 'b.bin': '\0\na\n' });
    merged(
      repo,
      { 'a.txt': wide(`OURS\n${base}`), 'b.bin': '\0\nOURS\na\n' },
      { 'a.txt': wide(`${base}THEIRS\n`), 'b.bin': '\0\na\nTHEIRS\n' },
      { 'a.txt': wide(`OURS\n${base}THEIRS\nBOTH\n`), 'b.bin': '\0\nOURS\na\nTHEIRS\nBOTH\n' },
    );
    assert.deepEqual((await lastAdded(repo)).files, ['BOTH']);
  });

  it("takes a file's name as it is, not as a pattern of git", async () => {
    const repo = newRepo('pattern');
    const name = ':(top)a.txt';
    const sides = ['x\0\none\n', 'x\0\ntwo\n'].map((text) => stored(repo, [], '100644', name, text));
    assert.deepEqual((await added(repo, stored(repo, sides, '100644', name, 'one\nMERGE\ntwo\n'), sides)).files, ['MERGE']);
  });

  it('is unreadable when it would have to name a file git cannot be given', async () => {
    const repo = newRepo('odd-name');
    const sides = ['x\0\none\n', 'x\0\ntwo\n'].map((text) => stored(repo, [], '100644', Buffer.from([0xe9]), text));
    const merge = stored(repo, sides, '100644', Buffer.from([0xe9]), 'text\n');
    assert.equal(whyOf(await read(repo, merge, sides)), 'a merge changes a file whose name is not UTF-8');
  });
});

describe('pushTexts: an answer of the diff that is not whole', () => {
  it('is unreadable wherever it stops, never the part that fitted', async () => {
    const repo = newRepo('stops', { 'a.txt': 'one\n' });
    commit(repo, { 'a.txt': 'two\nthree\n', 'b.txt': 'four\n' });
    const head = headOf(repo);
    const cutAt = (keep: (length: number) => number): Runner => (limitMs, maxBytes) => async (request: ProgramRequest): Promise<ProgramResult> => {
      const result = await nodeProgramRunner(limitMs, maxBytes)(request);
      return request.args.includes('diff-tree') ? { ...result, stdout: result.stdout.slice(0, keep(result.stdout.length)) } : result;
    };
    let whole = 0;
    const shown = [repo.git('rev-parse', 'HEAD^').trim()];
    assert.equal(whyOf(await read(repo, head, shown, cutAt((length) => (whole = length)))), 'read');
    assert.ok(whole > 200);
    // Every ninth place, right after the id, and each of the last ones, where little is missing.
    const places = Array.from({ length: whole }, (_, index) => index).filter((index) => index % 9 === 0 || index === 41 || index > whole - 8);
    for (const place of places) {
      assert.equal(whyOf(await read(repo, head, shown, cutAt(() => place))), UNEVEN, `cut at ${place} of ${whole}`);
    }
  });

  it('is unreadable when the counts of a hunk or the ids do not fit its lines', async () => {
    const repo = newRepo('counts', { 'a.txt': 'one\n' });
    merged(repo, { 'a.txt': 'one\nOURS\n' }, { 'a.txt': 'THEIRS\none\n' }, { 'a.txt': 'THEIRS\none\nBOTH\nOURS\n' });
    const parents = repo.git('rev-parse', 'HEAD^@').trim().split('\n');
    const changed = (change: (stdout: string) => string): Runner => (limitMs, maxBytes) => async (request: ProgramRequest): Promise<ProgramResult> => {
      const result = await nodeProgramRunner(limitMs, maxBytes)(request);
      if (!request.args.includes('diff-tree')) {
        return result;
      }
      const stdout = change(result.stdout);
      same = stdout === result.stdout;
      return { ...result, stdout };
    };
    let same = false;
    const cases: readonly ((stdout: string) => string)[] = [
      (stdout) => stdout.replace(/\+(\d+),\d+ @@@/, '+$1,9 @@@'),
      (stdout) => stdout.replace(/@@@ -(\d+),\d+/, '@@@ -$1,9'),
      (stdout) => stdout.replace(/^@@@ (.*) @@@/m, '@@ $1 @@'),
      (stdout) => stdout.replace('\n++BOTH', '\n+*BOTH'),
      (stdout) => stdout.replace('\n++BOTH', '\n+'),
      (stdout) => stdout.replace(/^index .*\n/m, ''),
      (stdout) => stdout.replace(/\0::\d+/, '\0::1'),
      (stdout) => stdout.replace(/(MM\0a\.txt\0)\0/, '$1x\0'),
      (stdout) => stdout.replace(/^[0-9a-f]+/, 'f'.repeat(40)),
      (stdout) => stdout + stdout,
      (stdout) => stdout + stdout.slice(stdout.indexOf('diff --')),
    ];
    assert.equal(whyOf(await read(repo, headOf(repo), parents, changed((stdout) => stdout))), 'read');
    for (const change of cases) {
      const why = whyOf(await read(repo, headOf(repo), parents, changed(change)));
      assert.equal(same, false, `${change} changes nothing`);
      assert.equal(why, UNEVEN, String(change));
    }
  });
});

describe("pushTexts with the host's listings", () => {
  const TYPE = 'application/x-git-upload-pack-advertisement';
  const WORD = 'moonbeam';
  const pkt = (line: string): string => (Buffer.byteLength(line) + 4).toString(16).padStart(4, '0') + line;

  /** What a push of `id` to acme/web adds, when that one refuses its listing and lib/web lists `upstream`. */
  async function pushed(repo: TempRepo, id: string, upstream: string): Promise<{ readonly texts: readonly string[]; readonly movedOn: number }> {
    const http = new FakeHttp()
      .answers('GET', 'https://github.com/acme/web.git/info/refs?service=git-upload-pack', 401)
      .answers('GET', 'https://github.com/lib/web.git/info/refs?service=git-upload-pack', 200, `${pkt('# service=git-upload-pack\n')}0000${pkt(`${upstream} refs/heads/main\0multi_ack\n`)}${pkt(`${repo.git('rev-parse', 'up').trim()} refs/heads/older\n`)}0000`, { 'content-type': TYPE });
    const deadline = deadlineIn(LONG_MS);
    const { git } = lineReads({ env: repo.env, deadline });
    const shown = await shownAlready([{ kind: 'repo', repo: 'acme/web' }], repo.dir, { git, deadline, codeHost: 'github.com', clientOf: () => http });
    const answer = await pushTexts([{ dst: 'refs/heads/topic', id, only: undefined }], shown.ids, repo.dir, { git, env: repo.env, deadline, tempRoot: repo.outside });
    assert.equal(answer.kind, 'read');
    return { texts: answer.kind === 'read' ? answer.texts.map(({ text }) => text) : [], movedOn: shown.movedOn.length };
  }

  /** A clone of lib/web, whose branch `up` holds words of its own, with one commit of the push's own on top. */
  function clone(name: string): TempRepo {
    const repo = newRepo(name, { 'a.txt': 'one\n' });
    repo.git('remote', 'add', 'upstream', 'https://github.com/lib/web.git');
    commit(repo, { 'up.txt': 'upstream words\n' }, 'upstream message');
    repo.git('branch', 'up');
    commit(repo, { 'own.txt': `own ${WORD}\n` }, `about ${WORD}`);
    return repo;
  }

  for (const [name, moved] of [['answers', false], ['has moved on', true]] as const) {
    it(`leaves out the upstream's commits when the destination refuses and the upstream ${name}`, async () => {
      const repo = clone(moved ? 'moved-on' : 'upstream');
      const { texts, movedOn } = await pushed(repo, headOf(repo), moved ? 'c'.repeat(40) : repo.git('rev-parse', 'up').trim());
      assert.equal(movedOn, moved ? 1 : 0);
      assert.equal(texts.filter((text) => text.includes(WORD)).length, 2);
      assert.equal(texts.some((text) => text.includes('upstream')), false);
    });
  }

  it("gives none of the upstream's lines for a merge of its branch", async () => {
    const repo = clone('merges-up');
    repo.git('checkout', '-q', 'up');
    commit(repo, { 'later.txt': 'later upstream words\n' }, 'later upstream message');
    repo.git('branch', '-f', 'up-now');
    repo.git('checkout', '-q', 'main');
    repo.git('merge', '-q', '--no-ff', '-m', 'take the new work in', 'up-now');
    repo.git('branch', '-f', 'up', 'up-now');
    const { texts } = await pushed(repo, headOf(repo), repo.git('rev-parse', 'up').trim());
    assert.equal(texts.some((text) => text.includes('upstream')), false);
    assert.ok(texts.some((text) => text.includes('take the new work in')));
  });
});

describe('pushTexts: large pushes', () => {
  /** The wide bound: past it the reading is not linear, whatever else the host does. */
  const BOUND_MS = 30_000;

  async function timed(repo: TempRepo, id: string, shown: readonly string[]): Promise<PushTexts> {
    const start = performance.now();
    const answer = await read(repo, id, shown);
    const took = performance.now() - start;
    assert.ok(took < BOUND_MS, `it took ${took} ms`);
    return answer;
  }

  it('reads 200 commits, one line of nearly 4 MB, a million short lines and a long renamed file in time', async (context) => {
    const repo = newRepo('large', { 'a.txt': 'one\n' });
    const first = headOf(repo);
    const stream = Array.from({ length: 200 }, (_, index) => `commit refs/heads/many\ncommitter Dana <> 1700000000 +0000\ndata 1\nm\n${index === 0 ? `from ${first}\n` : ''}M 644 inline f${index}\ndata 5\nline\n\n`).join('');
    assert.equal(spawnSync('git', ['fast-import', '--quiet'], { cwd: repo.dir, env: repo.env, input: stream }).status, 0);
    const line = commit(repo, { 'line.txt': `${'x'.repeat(4 * 1024 * 1024 - 2_000)}\n` });
    const short = commit(repo, { 'short.txt': 'x\n'.repeat(1_000_000) });
    const long = Array.from({ length: 200_000 }, (_, index) => `line ${index}\n`).join('');
    const before = commit(repo, { 'before.txt': long });
    const renamed = commit(repo, { 'before.txt': null, 'renamed.txt': long.replace('line 100000\n', 'changed\n') });
    for (const [name, id, shown, count] of [['200 commits', repo.git('rev-parse', 'many').trim(), first, 200], ['one line', line, first, 1], ['short lines', short, line, 1], ['a renamed file', renamed, before, 1]] as const) {
      const start = performance.now();
      const answer = await timed(repo, id, [shown]);
      context.diagnostic(`${name}: ${Math.round(performance.now() - start)} ms, ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB in use`);
      assert.equal(answer.kind === 'read' ? answer.texts.filter(({ where }) => where === 'file').length : answer.why, count);
    }
  });
});
