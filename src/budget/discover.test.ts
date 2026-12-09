import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverTranscripts } from '../adapters/hosts/claude-code/transcript-layout.ts';
import {
  nodeTranscriptFolders,
  nodeTranscriptSource,
  transcriptFoldersOn,
  type FolderFileCalls,
  type PathStats,
} from './discover.ts';

const ROOT = join('/', 'u', '.claude', 'projects');
const A = '0123abcd-0000-4000-8000-00000000000a';
const B = '0123abcd-0000-4000-8000-00000000000b';
const C = '0123abcd-0000-4000-8000-00000000000c';
const SINCE = Date.parse('2026-10-14T00:00:00Z');
const TODAY = SINCE + 3_600_000;
const YESTERDAY = SINCE - 3_600_000;

describe('nodeTranscriptFolders', () => {
  let dir = '';

  before(async () => {
    dir = realpathSync.native(await mkdtemp(join(tmpdir(), 'discover-')));
    await mkdir(join(dir, 'p1', A, 'subagents'), { recursive: true });
    await writeFile(join(dir, 'p1', `${A}.jsonl`), '{}\n');
    await writeFile(join(dir, 'p1', A, 'subagents', 'agent-1.jsonl'), '{}\n');
    const old = new Date(YESTERDAY);
    await utimes(join(dir, 'p1', A, 'subagents', 'agent-1.jsonl'), old, old);
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists files and folders with their last change', async () => {
    const entries = await nodeTranscriptFolders.entries(join(dir, 'p1'));
    assert.deepEqual(entries.map((entry) => [entry.name, entry.folder]).sort(), [
      [A, true],
      [`${A}.jsonl`, false],
    ]);
    const [sub] = await nodeTranscriptFolders.entries(join(dir, 'p1', A, 'subagents'));
    assert.equal(sub?.changedAt, YESTERDAY);
  });

  it('tells when a file last changed, and nothing for a missing file or a folder', async () => {
    assert.equal(await nodeTranscriptFolders.changedAt(join(dir, 'p1', A, 'subagents', 'agent-1.jsonl')), YESTERDAY);
    assert.equal(await nodeTranscriptFolders.changedAt(join(dir, 'p1', 'missing.jsonl')), undefined);
    assert.equal(await nodeTranscriptFolders.changedAt(join(dir, 'p1', A)), undefined);
    assert.equal(await nodeTranscriptFolders.changedAt(join(dir, 'p1', `${A}.jsonl`, 'below-a-file')), undefined);
  });

  it('lists nothing for a missing folder or a file', async () => {
    assert.deepEqual(await nodeTranscriptFolders.entries(join(dir, 'missing')), []);
    assert.deepEqual(await nodeTranscriptFolders.entries(join(dir, 'p1', `${A}.jsonl`)), []);
  });

  it('discovers through the real filesystem and reads the bytes', async () => {
    const found = await discoverTranscripts(nodeTranscriptSource, dir, SINCE);
    assert.deepEqual(found, [{ hostSession: A, main: [join(dir, 'p1', `${A}.jsonl`)], subagents: [], place: 'p1' }]);
    assert.equal(await nodeTranscriptSource.size(join(dir, 'p1', `${A}.jsonl`)), 3);
  });
});

describe('transcriptFoldersOn', () => {
  const failure = (code: string): Error => Object.assign(new Error(code), { code });
  const file = (mtimeMs: number): PathStats => ({ isDirectory: () => false, isFile: () => true, mtimeMs });
  const calls = (over: Partial<FolderFileCalls>): FolderFileCalls => ({
    readdir: async () => ['a.jsonl', 'b.jsonl'],
    stat: async () => file(1),
    ...over,
  });

  it('passes on an error listing a folder other than a missing one', async () => {
    const folders = transcriptFoldersOn(calls({ readdir: async () => Promise.reject(failure('EACCES')) }));
    await assert.rejects(folders.entries('/p'), { code: 'EACCES' });
  });

  it('leaves out an entry removed while the folder is listed', async () => {
    const folders = transcriptFoldersOn(
      calls({ stat: async (path) => (path.endsWith('a.jsonl') ? Promise.reject(failure('ENOENT')) : file(7)) }),
    );
    assert.deepEqual(await folders.entries('/p'), [{ name: 'b.jsonl', folder: false, changedAt: 7 }]);
  });

  it('passes on an error reading a listed entry other than a removed one', async () => {
    const folders = transcriptFoldersOn(calls({ stat: async () => Promise.reject(failure('EACCES')) }));
    await assert.rejects(folders.entries('/p'), { code: 'EACCES' });
  });

  it('passes on an error reading when a file changed other than a missing one', async () => {
    const folders = transcriptFoldersOn(calls({ stat: async () => Promise.reject(failure('EACCES')) }));
    await assert.rejects(folders.changedAt('/p/a.jsonl'), { code: 'EACCES' });
  });
});
