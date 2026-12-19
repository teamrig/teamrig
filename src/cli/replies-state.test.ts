import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { teamPaths } from '../core/home.ts';
import { formatClocks, type Clock } from '../sync/clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { earlierReplies, readReplies, readRepliesFile, repliesFilesOf } from './replies-state.ts';

const paths = teamPaths(join('kit', 'home'), 'crew', join('kit', 'claude'));
const [GITHUB_FOLDER_FILE, STATE_FILE] = earlierReplies(paths);

function clock(ref: string): Clock {
  return { tracker: 'github', repo: 'acme/web', ref, kind: 'bug', owner: 'alpha', title: `Thread ${ref}`, author: 'stranger', contributor: false, assignedTo: '', since: 1_000, remindedAt: undefined, toldAt: undefined, leadAtTarget: false };
}

function clocksText(...refs: string[]): string {
  return formatClocks(new Map(refs.map((ref) => [ref, clock(ref)])));
}

describe('readRepliesFile (T6504)', () => {
  it('reads the replies file first, then each older file in turn, newest first', () => {
    assert.ok(GITHUB_FOLDER_FILE !== undefined && STATE_FILE !== undefined, 'two older files are known');
    assert.deepEqual(repliesFilesOf(paths), [paths.replies, GITHUB_FOLDER_FILE, STATE_FILE]);
  });

  it('is undefined while no replies file is written', async () => {
    assert.equal(await readRepliesFile(new MemoryFiles(), paths), undefined);
    assert.deepEqual(await readReplies(new MemoryFiles(), paths), new Map());
  });

  it('names the replies file it read, over an older one', async () => {
    assert.ok(STATE_FILE !== undefined);
    const files = new MemoryFiles({ [paths.replies]: clocksText('gh:acme/web#1'), [STATE_FILE]: clocksText('gh:acme/web#2') });
    const read = await readRepliesFile(files, paths);
    assert.deepEqual([read?.path, [...(read?.read.clocks.keys() ?? [])], read?.read.state], [paths.replies, ['gh:acme/web#1'], 'read']);
  });

  it('falls back to the newest older file while the replies file is missing', async () => {
    assert.ok(GITHUB_FOLDER_FILE !== undefined && STATE_FILE !== undefined);
    const files = new MemoryFiles({ [GITHUB_FOLDER_FILE]: clocksText('gh:acme/web#3'), [STATE_FILE]: clocksText('gh:acme/web#2') });
    const read = await readRepliesFile(files, paths);
    assert.deepEqual([read?.path, [...(read?.read.clocks.keys() ?? [])]], [GITHUB_FOLDER_FILE, ['gh:acme/web#3']]);
  });

  it('says a damaged file was unreadable, and counts the damaged rows of one otherwise read', async () => {
    const damaged = await readRepliesFile(new MemoryFiles({ [paths.replies]: '{ not json' }), paths);
    assert.deepEqual([damaged?.path, damaged?.read.state, damaged?.read.clocks.size], [paths.replies, 'unreadable', 0]);
    const rows = JSON.stringify({ v: 2, clocks: [{ ...clock('gh:acme/web#1') }, { ref: 'torn' }] });
    const partly = await readRepliesFile(new MemoryFiles({ [paths.replies]: rows }), paths);
    assert.deepEqual([partly?.read.state, partly?.read.leftOut, partly?.read.clocks.size], ['read', 1, 1]);
  });
});
