import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryTranscripts } from '../../../testing/memory-transcripts.ts';
import { eventLine, sessionMetaLine } from './testing/rollout-lines.ts';
import { codexTranscriptFiles } from './transcript-files.ts';

const HOME = join('/', 'u');
const ROOT = join(HOME, '.codex', 'sessions');
const PROJECT = join('/', 'srv', 'app');
const OTHER = join('/', 'srv', 'other');
const A = '01a2349d-a447-7860-8769-1f8c9f1408d4';
const B = '01a2349d-b000-7000-8000-00000000000b';
const C = '01a2349d-c000-7000-8000-00000000000c';
const SINCE = Date.parse('2026-12-02T00:00:00Z');
const HOUR = 3_600_000;

const ROLLOUT_A = join(ROOT, '2026', '12', '01', `rollout-2026-12-01T09-00-00-${A}.jsonl`);
const ROLLOUT_B = join(ROOT, '2026', '12', '02', `rollout-2026-12-02T08-00-00-${B}.jsonl`);
const ROLLOUT_C = join(ROOT, '2026', '12', '02', `rollout-2026-12-02T10-00-00-${C}.jsonl`);

/** A started the day before and was resumed today, last; B ran today in the project; C today elsewhere. */
function world(): MemoryTranscripts {
  const files = new MemoryTranscripts();
  files.set(ROLLOUT_A, `${sessionMetaLine(A, PROJECT)}\n${eventLine('task_started')}\n`, SINCE + 3 * HOUR);
  files.set(ROLLOUT_B, `${sessionMetaLine(B, PROJECT)}\n`, SINCE + HOUR);
  files.set(ROLLOUT_C, `${sessionMetaLine(C, OTHER)}\n`, SINCE + 2 * HOUR);
  files.set(join(ROOT, '2026', '11', '30', `rollout-2026-11-30T09-00-00-${C}.jsonl.tmp`), 'not a rollout', SINCE + 4 * HOUR);
  files.set(join(ROOT, 'archive', '12', '02', `rollout-2026-12-02T08-00-00-${C}.jsonl`), 'not a dated folder', SINCE + 4 * HOUR);
  return files;
}

function sessionsOf(files: MemoryTranscripts, env: Readonly<Record<string, string>> = {}) {
  return codexTranscriptFiles(env, process.platform).of(files, HOME) ?? assert.fail('Codex names its sessions folder');
}

describe('Codex CLI transcriptFiles', () => {
  it('finds the rollouts written since a time, one session per thread id, skipping other names and folders', async () => {
    const files = sessionsOf(world());
    assert.deepEqual(await files.sessionsSince(SINCE + 2 * HOUR), [
      { hostSession: A, main: [ROLLOUT_A], subagents: [] },
      { hostSession: C, main: [ROLLOUT_C], subagents: [] },
    ], 'a rollout started before the time but resumed after it counts');
    assert.deepEqual(await files.sessionsSince(SINCE + 5 * HOUR), []);
  });

  it('reads them from the folder CODEX_HOME moves its own to', async () => {
    const moved = join('/', 'cfg', 'codex');
    const files = new MemoryTranscripts();
    const rollout = join(moved, 'sessions', '2026', '12', '02', `rollout-2026-12-02T08-00-00-${B}.jsonl`);
    files.set(rollout, `${sessionMetaLine(B, PROJECT)}\n`, SINCE);
    assert.deepEqual(await sessionsOf(files, { CODEX_HOME: moved }).sessionsSince(SINCE), [{ hostSession: B, main: [rollout], subagents: [] }]);
    assert.deepEqual(await sessionsOf(files).sessionsSince(SINCE), [], 'not from ~/.codex then');
  });

  it("finds a thread's one rollout by its id from any folder, as codex resume does", async () => {
    const files = sessionsOf(world());
    assert.equal(await files.fileOf(A, PROJECT), ROLLOUT_A);
    assert.equal(await files.fileOf(A, undefined), ROLLOUT_A);
    assert.equal(await files.resumeFileOf(OTHER, A), ROLLOUT_A);
    assert.equal(await files.resumeFileOf(PROJECT, '01a2349d-ffff-7000-8000-0000000000ff'), undefined);
  });

  it("names a project's newest rollout by the folder its first line ran in, an older day's resumed one too", async () => {
    const files = sessionsOf(world());
    assert.equal(await files.newestIn(PROJECT), ROLLOUT_A);
    assert.equal(await files.newestIn(OTHER), ROLLOUT_C);
    assert.equal(await files.newestIn(join('/', 'srv', 'none')), undefined);
  });

  it('passes over a rollout whose first line is not its session_meta, or is cut off', async () => {
    const files = world();
    files.set(ROLLOUT_A, `${eventLine('task_started')}\n${sessionMetaLine(A, PROJECT)}\n`, SINCE + 3 * HOUR);
    files.set(ROLLOUT_C, sessionMetaLine(C, PROJECT), SINCE + 2 * HOUR);
    assert.equal(await sessionsOf(files).newestIn(PROJECT), ROLLOUT_B);
  });

  it("names when any of a set of threads last wrote, undefined for none", async () => {
    const files = sessionsOf(world());
    assert.equal(await files.lastWriteOf([B, C]), SINCE + 2 * HOUR);
    assert.equal(await files.lastWriteOf([A, B]), SINCE + 3 * HOUR);
    assert.equal(await files.lastWriteOf(['01a2349d-ffff-7000-8000-0000000000ff']), undefined);
    assert.equal(await files.lastWriteOf([]), undefined);
  });

  it('resumes a rollout in the project it is asked for, and nothing that is not a rollout', () => {
    const files = sessionsOf(world());
    assert.equal(files.resumeFolderOf(ROLLOUT_C, '', PROJECT), PROJECT);
    assert.equal(files.resumeFolderOf(join(ROOT, 'notes.jsonl'), '', PROJECT), undefined);
  });
});
