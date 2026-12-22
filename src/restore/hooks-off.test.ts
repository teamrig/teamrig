import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_MINUTE } from '../core/time.ts';
import type { RestoreEntry } from './entry.ts';
import { HOOKLESS_MS } from './hookless.ts';
import { hooksOff, type HooksOffReads } from './hooks-off.ts';

const NOW = Date.parse('2030-01-08T12:00:00Z');
const ALPHA = '0123abcd-0000-4000-8000-00000000000a';
const FROM_INPUT = '/u/.claude/projects/app/input.jsonl';
const FROM_ENTRY = '/u/.claude/projects/app/entry.jsonl';

function entry(updatedAt: number): RestoreEntry {
  return {
    hostSession: ALPHA,
    projectDir: '/work/app',
    transcriptPath: FROM_ENTRY,
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 7000,
    team: undefined,
    session: undefined,
    state: 'working',
    createdAt: NOW - 5 * HOOKLESS_MS,
    updatedAt,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
  };
}

/** Reads that answer from fixed values and record which reads were made, and of which path. */
class FakeReads implements HooksOffReads {
  readonly calls: string[] = [];
  private readonly found: RestoreEntry | undefined;
  private readonly changed: number | undefined;
  private readonly reply: number | undefined;

  constructor(found: RestoreEntry | undefined, changed: number | undefined, reply: number | undefined) {
    this.found = found;
    this.changed = changed;
    this.reply = reply;
  }

  entry(hostSession: string): Promise<RestoreEntry | undefined> {
    this.calls.push(`entry ${hostSession}`);
    return Promise.resolve(this.found);
  }

  changedAt(path: string): Promise<number | undefined> {
    this.calls.push(`changedAt ${path}`);
    return Promise.resolve(this.changed);
  }

  replyAtEnd(path: string): Promise<number | undefined> {
    this.calls.push(`replyAtEnd ${path}`);
    return Promise.resolve(this.reply);
  }
}

describe('hooksOff', () => {
  it('answers false from a fresh entry alone, reading no transcript', async () => {
    const reads = new FakeReads(entry(NOW - HOOKLESS_MS), NOW, NOW);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), false);
    assert.deepEqual(reads.calls, [`entry ${ALPHA}`]);
  });

  it('answers true when the last reply came over HOOKLESS_MS after the last hook', async () => {
    const reads = new FakeReads(entry(NOW - 2 * HOOKLESS_MS), NOW - MS_PER_MINUTE, NOW - MS_PER_MINUTE);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), true);
    assert.deepEqual(reads.calls, [`entry ${ALPHA}`, `changedAt ${FROM_INPUT}`, `replyAtEnd ${FROM_INPUT}`]);
  });

  it('answers false for a stale entry whose transcript did not move past it: an idle tab, reading no transcript', async () => {
    const hookAt = NOW - 3 * HOOKLESS_MS;
    const reads = new FakeReads(entry(hookAt), hookAt + HOOKLESS_MS, undefined);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), false);
    assert.deepEqual(reads.calls, [`entry ${ALPHA}`, `changedAt ${FROM_INPUT}`]);
  });

  it('answers false when the transcript moved past a stale entry with no reply: a /reload-plugins line, not a turn', async () => {
    const hookAt = NOW - 3 * HOOKLESS_MS;
    const reads = new FakeReads(entry(hookAt), NOW, hookAt + MS_PER_MINUTE);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), false);
  });

  it('answers true for a session that replied with no entry: its hooks never ran', async () => {
    const reads = new FakeReads(undefined, NOW, NOW - MS_PER_MINUTE);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), true);
  });

  it('answers false for a session with no entry and no reply yet: a tab not yet prompted', async () => {
    const reads = new FakeReads(undefined, NOW, undefined);
    assert.equal(await hooksOff(reads, ALPHA, FROM_INPUT, NOW), false);
  });

  it("reads the entry's transcript when the status input names none", async () => {
    const reads = new FakeReads(entry(NOW - 2 * HOOKLESS_MS), NOW, NOW);
    assert.equal(await hooksOff(reads, ALPHA, undefined, NOW), true);
    assert.deepEqual(reads.calls, [`entry ${ALPHA}`, `changedAt ${FROM_ENTRY}`, `replyAtEnd ${FROM_ENTRY}`]);
  });

  it('answers false with no transcript named anywhere, or no file there', async () => {
    assert.equal(await hooksOff(new FakeReads(undefined, NOW, NOW), ALPHA, undefined, NOW), false);
    assert.equal(await hooksOff(new FakeReads(entry(NOW - 2 * HOOKLESS_MS), undefined, NOW), ALPHA, FROM_INPUT, NOW), false);
  });
});
