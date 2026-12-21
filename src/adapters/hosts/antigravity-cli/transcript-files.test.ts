import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import type { TranscriptFolders, TranscriptPlaces } from '../../../plugin-api/index.ts';
import { MemoryTranscripts } from '../../../testing/memory-transcripts.ts';
import { hostPaths } from './paths.ts';
import { antigravitySessionTranscripts, antigravityTranscriptFiles } from './transcript-files.ts';

const HOME = posix.join('/', 'people', 'sam');
const BRAIN = posix.join(HOME, '.gemini', 'antigravity-cli', 'brain');
const PROJECT = posix.join('/', 'work', 'app');
const OTHER = posix.join('/', 'work', 'other');
const A = '0a96fa6d-1887-4a20-86ee-57861bd24131';
const B = '0c54c10d-b8ac-4ac8-b657-fcd4bbb73672';
const C = '11afa6c6-1f1e-4606-b135-175f8833ed51';
const MISSING = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const SINCE = Date.parse('2026-12-20T00:00:00Z');
const HOUR = 3_600_000;

function fullLog(brainDir: string, id: string, path: typeof posix = posix): string {
  return path.join(brainDir, id, '.system_generated', 'logs', 'transcript_full.jsonl');
}

function world(): MemoryTranscripts {
  const files = new MemoryTranscripts();
  files.set(fullLog(BRAIN, B), '{"type":"USER_INPUT"}\n', SINCE + 2 * HOUR);
  files.set(fullLog(BRAIN, A), '{"type":"USER_INPUT"}\n', SINCE + HOUR);
  files.set(fullLog(BRAIN, C), '{"type":"USER_INPUT"}\n', SINCE - HOUR);
  // Short transcript without transcript_full.jsonl is not picked up as a full transcript.
  files.set(posix.join(BRAIN, '22222222-2222-4222-8222-222222222222', '.system_generated', 'logs', 'transcript.jsonl'), '{}\n', SINCE + 3 * HOUR);
  // Non-UUID folder and plain files under brain/ are skipped.
  files.set(fullLog(BRAIN, 'not-a-uuid'), '{}\n', SINCE + 3 * HOUR);
  files.set(posix.join(BRAIN, 'stray.jsonl'), '{}\n', SINCE + 3 * HOUR);
  return files;
}

describe('Antigravity CLI transcriptFiles', () => {
  it('returns undefined when paths has no transcriptsFolder', () => {
    assert.equal(antigravityTranscriptFiles({ transcriptsFolder: () => undefined }, 'linux').of(world(), HOME), undefined);
  });

  it('discovers transcript_full.jsonl files written since a time, sorted by conversation UUID', async () => {
    const sessions = antigravityTranscriptFiles(hostPaths('linux'), 'linux').of(world(), HOME) ?? assert.fail('brain folder is known');
    assert.deepEqual(await sessions.sessionsSince(SINCE), [
      { hostSession: A, main: [fullLog(BRAIN, A)], subagents: [] },
      { hostSession: B, main: [fullLog(BRAIN, B)], subagents: [] },
    ]);
    assert.deepEqual(await sessions.sessionsSince(SINCE + 2 * HOUR), [
      { hostSession: B, main: [fullLog(BRAIN, B)], subagents: [] },
    ]);
    assert.deepEqual(await sessions.sessionsSince(SINCE + 4 * HOUR), []);
  });

  it('finds a conversation transcript by UUID in fileOf and resumeFileOf, and rejects unknown or non-UUID ids', async () => {
    const sessions = antigravityTranscriptFiles(hostPaths('linux'), 'linux').of(world(), HOME) ?? assert.fail('brain folder is known');
    assert.equal(await sessions.fileOf(A, PROJECT), fullLog(BRAIN, A));
    assert.equal(await sessions.fileOf(A, undefined), fullLog(BRAIN, A));
    assert.equal(await sessions.resumeFileOf(OTHER, B), fullLog(BRAIN, B));
    assert.equal(await sessions.fileOf(MISSING, PROJECT), undefined);
    assert.equal(await sessions.resumeFileOf(PROJECT, MISSING), undefined);
    assert.equal(await sessions.fileOf('../escape', PROJECT), undefined);
  });

  it('returns undefined from newestIn because brain transcripts carry no project folder', async () => {
    const sessions = antigravityTranscriptFiles(hostPaths('linux'), 'linux').of(world(), HOME) ?? assert.fail('brain folder is known');
    assert.equal(await sessions.newestIn(PROJECT), undefined);
  });

  it('returns the newest write time across the named conversations without listing brain/', async () => {
    const files = world();
    let listed = 0;
    const noList: TranscriptFolders = {
      entries: async () => {
        listed += 1;
        throw new Error('lastWriteOf must not list brain/');
      },
      changedAt: (file) => files.changedAt(file),
    };
    const sessions = antigravitySessionTranscripts(noList, BRAIN, 'linux');
    assert.equal(await sessions.lastWriteOf([A, B, A]), SINCE + 2 * HOUR);
    assert.equal(await sessions.lastWriteOf([C, MISSING, 'not-a-uuid']), SINCE - HOUR);
    assert.equal(await sessions.lastWriteOf([MISSING]), undefined);
    assert.equal(await sessions.lastWriteOf([]), undefined);
    assert.equal(listed, 0);
  });

  it('recognizes valid brain transcript paths in resumeFolderOf on linux and win32, rejecting any other path', () => {
    const linuxSessions = antigravityTranscriptFiles(hostPaths('linux'), 'linux').of(world(), HOME) ?? assert.fail('brain folder is known');
    assert.equal(linuxSessions.resumeFolderOf(fullLog(BRAIN, A), '', PROJECT), PROJECT);
    assert.equal(linuxSessions.resumeFolderOf(posix.join(BRAIN, A, '.system_generated', 'logs', 'transcript.jsonl'), '', PROJECT), undefined);
    assert.equal(linuxSessions.resumeFolderOf(posix.join(BRAIN, A, '.system_generated', 'other', 'transcript_full.jsonl'), '', PROJECT), undefined);
    assert.equal(linuxSessions.resumeFolderOf(posix.join(BRAIN, A, 'other', 'logs', 'transcript_full.jsonl'), '', PROJECT), undefined);
    assert.equal(linuxSessions.resumeFolderOf(posix.join(BRAIN, 'not-a-uuid', '.system_generated', 'logs', 'transcript_full.jsonl'), '', PROJECT), undefined);
    assert.equal(linuxSessions.resumeFolderOf(posix.join('/', 'other', A, '.system_generated', 'logs', 'transcript_full.jsonl'), '', PROJECT), undefined);

    const winHome = win32.join('C:', 'people', 'sam');
    const winBrain = win32.join(winHome, '.gemini', 'antigravity-cli', 'brain');
    const winProject = win32.join('C:', 'work', 'app');
    const winSessions = antigravityTranscriptFiles(hostPaths('win32'), 'win32').of(new MemoryTranscripts(), winHome) ?? assert.fail('win32 brain folder is known');
    assert.equal(winSessions.resumeFolderOf(fullLog(winBrain, A, win32), '', winProject), winProject);
    assert.equal(winSessions.resumeFolderOf(fullLog(winBrain, A, win32).toUpperCase(), '', winProject), winProject);
  });

  it('discovers transcripts under Windows paths', async () => {
    const winHome = win32.join('C:', 'people', 'sam');
    const winBrain = win32.join(winHome, '.gemini', 'antigravity-cli', 'brain');
    const file = fullLog(winBrain, A, win32);
    const places: TranscriptPlaces = {
      entries: async (dir) => (dir === winBrain ? [{ name: A, folder: true, changedAt: SINCE }] : []),
      changedAt: async (candidate) => (candidate === file ? SINCE : undefined),
      read: async () => Buffer.alloc(0),
    };
    const sessions = antigravityTranscriptFiles(hostPaths('win32'), 'win32').of(places, winHome) ?? assert.fail('win32 brain folder is known');
    assert.deepEqual(await sessions.sessionsSince(SINCE), [{ hostSession: A, main: [file], subagents: [] }]);
    assert.equal(await sessions.fileOf(A, undefined), file);
  });
});
