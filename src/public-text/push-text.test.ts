import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import { deadlineIn, lineReads } from './git-reads.ts';
import type { PushObjectsDeps } from './push-objects.ts';
import { pushTexts, type PushText, type PushTexts } from './push-text.ts';

/** Long enough for git on a loaded host. */
const LONG_MS = 60_000;
const MISSING = 'git could not read every object the check needs';
const UNEVEN = 'git gave an answer the check could not read to its end';
const GONE = 'f'.repeat(40);

const temps: TempRepo[] = [];
after(() => temps.forEach((temp) => temp.remove()));

function newRepo(name: string): TempRepo {
  const repo = new TempRepo(`push-text-${name}`).init();
  temps.push(repo);
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  return repo;
}

/** Commits what `files` hold with `message` and gives the new commit's id. */
function commit(repo: TempRepo, message: string, files: Readonly<Record<string, string>> = {}): string {
  Object.entries(files).forEach(([path, text]) => repo.write(path, text));
  repo.git('add', '-A');
  repo.git('commit', '-q', '--allow-empty', '-m', message);
  return repo.git('rev-parse', 'HEAD').trim();
}

/** Stores an object with these very bytes and gives its id. */
function made(repo: TempRepo, type: 'commit' | 'tag' | 'blob', bytes: string | Buffer): string {
  const { status, stdout, stderr } = spawnSync('git', ['hash-object', '-w', '--literally', '-t', type, '--stdin'], { cwd: repo.dir, env: repo.env, input: bytes });
  assert.equal(status, 0, String(stderr));
  return String(stdout).trim();
}

const PERSON = `Dana Example <${['dana', 'example.com'].join('@')}> 1700000000 +0000`;
/** A commit of an empty folder with these headers, stored as it is. */
function madeCommit(repo: TempRepo, headers: string, message: string | Buffer): string {
  const tree = made(repo, 'blob', '') && repo.git('write-tree').trim();
  return made(repo, 'commit', Buffer.concat([Buffer.from(`tree ${tree}\nauthor ${PERSON}\ncommitter ${PERSON}\n${headers}\n`), Buffer.from(message)]));
}

interface Push extends Partial<PushObjectsDeps> {
  readonly shown?: readonly string[];
  readonly dst?: string;
  readonly dir?: string;
}

function read(repo: TempRepo, ids: readonly string[], { shown = [], dst = 'refs/heads/topic', dir = repo.dir, ...more }: Push = {}): Promise<PushTexts> {
  const deadline = deadlineIn(LONG_MS);
  const deps: PushObjectsDeps = { git: lineReads({ env: repo.env, deadline }).git, env: repo.env, deadline, tempRoot: repo.outside, ...more };
  return pushTexts(ids.map((id) => ({ dst, id, only: undefined })), shown, dir, deps);
}

async function textsOf(repo: TempRepo, ids: readonly string[], push?: Push): Promise<readonly PushText[]> {
  const answer = await read(repo, ids, push);
  assert.equal(answer.kind, 'read', answer.kind === 'unreadable' ? answer.why : undefined);
  return answer.kind === 'read' ? answer.texts : [];
}
const of = (texts: readonly PushText[], where: PushText['where']): readonly string[] => texts.filter((text) => text.where === where).map(({ text }) => text);
const whyOf = (answer: PushTexts): string => (answer.kind === 'read' ? 'read' : answer.why);
/** The message at the end of each commit text. */
const messages = (texts: readonly PushText[]): readonly string[] => of(texts, 'commit').map((text) => text.slice(text.indexOf('\n\n') + 2).trim());

describe('pushTexts: refs and commits', () => {
  it('gives the full name of each ref on the other side, also for one whose commits are all shown', async () => {
    const repo = newRepo('names');
    const id = commit(repo, 'one');
    assert.deepEqual(await textsOf(repo, [id], { shown: [id], dst: 'refs/heads/wip/é' }), [{ where: 'ref', text: 'refs/heads/wip/é' }]);
  });

  it('reads nothing for a push that sends no ref', async () => {
    const repo = newRepo('none');
    assert.deepEqual(await read(repo, [], { runnerOf: () => assert.fail('no git') }), { kind: 'read', texts: [] });
  });

  it('gives the messages of the new commits only, each once', async () => {
    const repo = newRepo('new');
    const first = commit(repo, 'first');
    const second = commit(repo, 'second');
    const third = commit(repo, 'third\n\nIts body.');
    assert.deepEqual(messages(await textsOf(repo, [third, second], { shown: [first] })), ['third\n\nIts body.', 'second']);
    assert.equal(messages(await textsOf(repo, [third])).length, 3);
  });

  it('keeps author and committer apart from the rest of a commit', async () => {
    const repo = newRepo('people');
    const texts = await textsOf(repo, [madeCommit(repo, '', 'subject\n\nauthor of this: nobody\n')]);
    assert.deepEqual(of(texts, 'person'), [`author ${PERSON}`, `committer ${PERSON}`]);
    assert.deepEqual(of(texts, 'commit').map((text) => text.replace(/^tree [0-9a-f]+/, 'tree')), ['tree\n\nsubject\n\nauthor of this: nobody\n']);
  });

  it('gives every other header, one it does not know and a signature too', async () => {
    const repo = newRepo('headers');
    const [text = ''] = of(await textsOf(repo, [madeCommit(repo, 'gpgsig -----BEGIN\n note in it\n -----END\nx-note some words\n', 'subject\n')]), 'commit');
    assert.match(text, /^gpgsig -----BEGIN\n note in it\n -----END\nx-note some words\n\nsubject\n$/m);
  });

  it('gives the tag a merge holds, its tagger among the people', async () => {
    const repo = newRepo('mergetag');
    const texts = await textsOf(repo, [madeCommit(repo, `mergetag object ${GONE}\n type commit\n tag v1\n tagger Robin ${PERSON}\n \n words of the tag\n`, 'subject\n')]);
    assert.equal(of(texts, 'person').at(-1), `tagger Robin ${PERSON}`);
    assert.match(of(texts, 'commit').join(''), /\ntag v1\n\nwords of the tag\n\nsubject\n$/);
  });

  it('decodes a commit in the encoding it names', async () => {
    const repo = newRepo('encoding');
    const texts = await textsOf(repo, [madeCommit(repo, 'encoding ISO-8859-1\n', Buffer.from('caf\xe9\n', 'latin1'))]);
    assert.deepEqual(messages(texts), ['café']);
  });

  it('is unreadable for an encoding the platform does not know, one that is not written in ASCII and two at once', async () => {
    const repo = newRepo('encodings');
    for (const headers of ['encoding no-such-name\n', 'encoding utf-16le\n', 'encoding utf-8\nencoding latin1\n']) {
      assert.equal(whyOf(await read(repo, [madeCommit(repo, headers, 'subject\n')])), 'a commit or tag has an encoding the check does not know', headers);
    }
  });

  it('reads a notes ref as the commit it is', async () => {
    const repo = newRepo('notes');
    commit(repo, 'one');
    repo.git('notes', 'add', '-m', 'the note');
    const id = repo.git('rev-parse', 'refs/notes/commits').trim();
    assert.equal(messages(await textsOf(repo, [id], { dst: 'refs/notes/commits' })).length, 1);
  });

  it('reads 200 commits and calls one more too many', async () => {
    const repo = newRepo('many');
    const stream = Array.from({ length: 201 }, (_, index) => `commit refs/heads/main\ncommitter ${PERSON}\ndata 2\n${'\n'.padStart(2, String(index % 10))}\n`).join('');
    const { status, stderr } = spawnSync('git', ['fast-import', '--quiet'], { cwd: repo.dir, env: repo.env, input: stream });
    assert.equal(status, 0, String(stderr));
    const [last = '', first = ''] = [repo.git('rev-parse', 'main').trim(), repo.git('rev-list', '--max-parents=0', 'main').trim()];
    assert.equal(messages(await textsOf(repo, [last], { shown: [first] })).length, 200);
    assert.equal(whyOf(await read(repo, [last])), 'the push holds more commits than the check reads');
  });
});

describe('pushTexts: tags, files and folders', () => {
  it('reads a tag of a tag down to its commits, taggers apart', async () => {
    const repo = newRepo('tags');
    commit(repo, 'tagged commit');
    repo.git('tag', '-a', '-m', 'inner words', 'inner');
    repo.git('tag', '-a', '-m', 'outer words', 'outer', 'inner');
    const texts = await textsOf(repo, [repo.git('rev-parse', 'outer').trim()]);
    assert.deepEqual(of(texts, 'tag').map((text) => text.replace(/^object [0-9a-f]+/, 'object')), ['object\ntype tag\ntag outer\n\nouter words\n', 'object\ntype commit\ntag inner\n\ninner words\n']);
    assert.equal(of(texts, 'person').filter((text) => text.startsWith('tagger Dana Example <')).length, 2);
    assert.deepEqual(messages(texts), ['tagged commit']);
  });

  it('leaves out a tag the host shows, and what a new one names when that is shown', async () => {
    const repo = newRepo('shown-tag');
    const id = commit(repo, 'one');
    repo.git('tag', '-a', '-m', 'words', 'v1');
    const tag = repo.git('rev-parse', 'v1').trim();
    assert.deepEqual((await textsOf(repo, [tag], { shown: [tag] })).map(({ where }) => where), ['ref']);
    assert.deepEqual((await textsOf(repo, [tag], { shown: [id] })).map(({ where }) => where), ['ref', 'person', 'tag']);
  });

  it('reads a ref to a file: UTF-8, UTF-16 by its mark, and no text where it has NUL bytes', async () => {
    const repo = newRepo('blobs');
    const wide = Buffer.from('\ufeffwide words\n', 'utf16le');
    const files = [Buffer.from('plain é\n'), wide, Buffer.from(wide).swap16(), Buffer.from('a\0b\n')].map((bytes) => made(repo, 'blob', bytes));
    assert.deepEqual(of(await textsOf(repo, files), 'file'), ['plain é\n', 'wide words\n', 'wide words\n']);
  });

  it('is unreadable for a ref to a folder', async () => {
    const repo = newRepo('tree');
    commit(repo, 'one', { 'a.txt': 'a\n' });
    assert.equal(whyOf(await read(repo, [repo.git('rev-parse', 'HEAD^{tree}').trim()])), 'a ref of the push names a folder, not a commit');
  });

  it('is unreadable past 4 MB of text, all texts together', async () => {
    const repo = newRepo('large');
    const half = 'x'.repeat(2 * 1024 * 1024);
    const ids = [made(repo, 'blob', `${half}a`), made(repo, 'blob', `${half}b`)];
    assert.equal(of(await textsOf(repo, ids.slice(1)), 'file').length, 1);
    assert.equal(whyOf(await read(repo, ids)), 'the push holds more text than the check reads');
  });
});

describe('pushTexts: what cannot be read', () => {
  it('names a sent id that is gone, or what a tag names, as unreadable', async () => {
    const repo = newRepo('gone');
    const tag = made(repo, 'tag', `object ${GONE}\ntype commit\ntag v1\ntagger ${PERSON}\n\nwords\n`);
    for (const id of [GONE, tag]) {
      assert.deepEqual(await read(repo, [id]), { kind: 'unreadable', why: MISSING, shallow: false });
    }
  });

  it('says so of a shallow clone, also where git names the missing object and ends well', async () => {
    const repo = newRepo('shallow');
    commit(repo, 'one');
    commit(repo, 'two');
    const dir = join(repo.outside, 'shallow');
    repo.git('clone', '-q', '--depth=1', `file://${repo.dir.replace(/^(?!\/)/, '/').replaceAll('\\', '/')}`, dir);
    const head = repo.git('rev-parse', 'HEAD').trim();
    for (const id of [GONE, head]) {
      assert.deepEqual(await read(repo, [id], { dir }), { kind: 'unreadable', why: MISSING, shallow: true });
    }
  });

  it('is unreadable, not empty, when an id the host shows is gone', async () => {
    const repo = newRepo('shown-gone');
    assert.equal(whyOf(await read(repo, [commit(repo, 'one')], { shown: [GONE] })), MISSING);
  });

  it('is unreadable for a tag that names nothing', async () => {
    const repo = newRepo('odd-tag');
    assert.equal(whyOf(await read(repo, [made(repo, 'tag', `tag v1\ntagger ${PERSON}\n\nwords\n`)])), UNEVEN);
  });

  it('takes no answer that stops short or runs on, at any of its reads', async () => {
    const repo = newRepo('uneven');
    commit(repo, 'one');
    repo.git('tag', '-a', '-m', 'words', 'v1');
    const id = repo.git('rev-parse', 'v1').trim();
    const changed = (word: string, change: (stdout: string) => string): NonNullable<PushObjectsDeps['runnerOf']> => (limitMs, maxBytes) => async (request: ProgramRequest): Promise<ProgramResult> => {
      const result = await nodeProgramRunner(limitMs, maxBytes)(request);
      return request.args.some((arg) => arg.startsWith(word)) ? { ...result, stdout: change(result.stdout) } : result;
    };
    for (const word of ['--batch-check', '--batch=', 'rev-list']) {
      assert.equal(whyOf(await read(repo, [id], { runnerOf: changed(word, (stdout) => stdout) })), 'read');
      for (const change of [(stdout: string) => stdout.slice(0, -1), (stdout: string) => `${stdout}x`, (stdout: string) => stdout.replace(/^..../, 'zzzz'), () => 'x\n']) {
        assert.equal(whyOf(await read(repo, [id], { runnerOf: changed(word, change) })), UNEVEN, `${word}: ${change}`);
      }
    }
    assert.equal(whyOf(await read(repo, [id], { runnerOf: changed('--batch', () => '') })), UNEVEN);
  });

  it('passes on an error that is not its own', async () => {
    const repo = newRepo('throws');
    const git: PushObjectsDeps['git'] = () => Promise.reject(new Error('from the reads'));
    await assert.rejects(read(repo, [GONE], { git }), /from the reads/);
  });
});
