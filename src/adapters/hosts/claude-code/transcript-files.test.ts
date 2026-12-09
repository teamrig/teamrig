import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryTranscripts } from '../../../testing/memory-transcripts.ts';
import { hostPaths } from './paths.ts';
import { transcriptFiles } from './transcript-files.ts';
import { claudeProjectSlug } from './transcript-layout.ts';

const HOME = join('/', 'u');
const PATHS = hostPaths({}, process.platform);
const ROOT = PATHS.transcriptsFolder(HOME) ?? assert.fail('Claude Code names its transcripts folder');
const A = '0123abcd-0000-4000-8000-00000000000a';
const B = '0123abcd-0000-4000-8000-00000000000b';
const PROJECT = join('/', 'srv', 'my.app');
const SLUG = '-srv-my-app';
const SINCE = Date.parse('2026-12-02T00:00:00Z');
const TODAY = SINCE + 3_600_000;
const YESTERDAY = SINCE - 3_600_000;

function world(): MemoryTranscripts {
  const files = new MemoryTranscripts();
  files.set(join(ROOT, SLUG, `${A}.jsonl`), JSON.stringify({ cwd: PROJECT }), TODAY);
  files.set(join(ROOT, SLUG, A, 'subagents', 'agent-1.jsonl'), 's', TODAY);
  files.set(join(ROOT, 'other', `${A}.jsonl`), 'a elsewhere', TODAY + 1);
  files.set(join(ROOT, SLUG, `${B}.jsonl`), 'b', YESTERDAY);
  return files;
}

describe('Claude Code transcriptFiles', () => {
  it("finds nothing for a person whose transcripts folder its paths do not name", () => {
    assert.equal(transcriptFiles({ transcriptsFolder: () => undefined }, process.platform).of(world(), HOME), undefined);
  });

  it('finds the sessions written since a time, with their subagents, in its transcripts folder', async () => {
    const files = transcriptFiles(PATHS, process.platform).of(world(), HOME) ?? assert.fail('the folder is known');
    assert.deepEqual(await files.sessionsSince(SINCE), [
      { hostSession: A, main: [join(ROOT, SLUG, `${A}.jsonl`), join(ROOT, 'other', `${A}.jsonl`)].sort(), subagents: [join(ROOT, SLUG, A, 'subagents', 'agent-1.jsonl')], place: SLUG },
    ]);
  });

  it('names the place of a session that ran under the home folder from the home folder it is given, as ~', async () => {
    const files = new MemoryTranscripts();
    files.set(join(ROOT, claudeProjectSlug(join(HOME, 'app')), `${A}.jsonl`), 'a', TODAY);
    const found = transcriptFiles(PATHS, process.platform).of(files, HOME) ?? assert.fail('the folder is known');
    assert.deepEqual((await found.sessionsSince(SINCE)).map(({ place }) => place), ['~-app']);
  });

  it("finds a session's transcript in its project's folder first, else its newest anywhere", async () => {
    const files = transcriptFiles(PATHS, process.platform).of(world(), HOME) ?? assert.fail('the folder is known');
    assert.equal(await files.fileOf(A, PROJECT), join(ROOT, SLUG, `${A}.jsonl`));
    assert.equal(await files.fileOf(A, undefined), join(ROOT, 'other', `${A}.jsonl`));
    assert.equal(await files.fileOf('0123abcd-0000-4000-8000-0000000000ff', PROJECT), undefined);
  });

  it('resumes a session in a project only from its transcript in that project\'s folder', async () => {
    const files = transcriptFiles(PATHS, process.platform).of(world(), HOME) ?? assert.fail('the folder is known');
    assert.equal(await files.resumeFileOf(PROJECT, B), join(ROOT, SLUG, `${B}.jsonl`));
    assert.equal(await files.resumeFileOf(join('/', 'srv', 'elsewhere'), A), undefined, 'claude --resume finds no transcript filed under another folder');
  });

  it("names a project's newest transcript, a session's last write and the folder it resumes in", async () => {
    const files = transcriptFiles(PATHS, process.platform).of(world(), HOME) ?? assert.fail('the folder is known');
    assert.equal(await files.newestIn(PROJECT), join(ROOT, SLUG, `${A}.jsonl`));
    assert.equal(await files.lastWriteOf([A, B]), TODAY + 1);
    assert.equal(files.resumeFolderOf(join(ROOT, SLUG, `${A}.jsonl`), '', PROJECT), PROJECT);
    assert.equal(files.resumeFolderOf(join(ROOT, 'other', `${A}.jsonl`), '', PROJECT), undefined);
  });
});
