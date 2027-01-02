import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { IDLE_COMPACTION_FORMAT, IdleCompactionStore, onEmptyPrompt } from './idle-compaction.ts';

const PATHS = { tabs: join('/', 'team', 'state', 'tabs') };
const NOTE = join(PATHS.tabs, 'idle-compactions', 'alpha.json');
const AT = '2030-01-08T10:00:00.000Z';
const READY = { state: 'ready', kind: null, text: null, task: null } as const;
const DECISION = { state: 'decision', kind: 'decision', text: 'Decision needed: ship T12 today?', task: 'T12' } as const;

describe('onEmptyPrompt', () => {
  it('holds for the states a tab shows between turns, not for one inside a turn', () => {
    assert.deepEqual((['ready', 'decision', 'error'] as const).map(onEmptyPrompt), [true, true, true]);
    assert.deepEqual((['working', 'waiting', 'compacting'] as const).map(onEmptyPrompt), [false, false, false]);
  });
});

describe('IdleCompactionStore', () => {
  it("takes the note once: its compaction's end finds the tab it noted, a second end finds none", async () => {
    const files = new MemoryFiles();
    const notes = new IdleCompactionStore(files, PATHS);
    await notes.note('alpha', AT, READY);
    assert.deepEqual(await notes.take('alpha'), READY);
    assert.equal(await notes.take('alpha'), undefined);
    assert.equal(await files.read(NOTE), undefined);
  });

  it('keeps what a tab put to the user, so its decision or error outlives the compaction (#1065)', async () => {
    const notes = new IdleCompactionStore(new MemoryFiles(), PATHS);
    const shown = { ...DECISION, session: 'alpha', pid: 42, since: AT };
    await notes.note('alpha', AT, shown);
    assert.deepEqual(await notes.take('alpha'), DECISION, 'only the state and the ask are kept');
    const error = { state: 'error', kind: 'error', text: 'an API error', task: null } as const;
    await notes.note('alpha', AT, error);
    assert.deepEqual(await notes.take('alpha'), error);
  });

  it("keeps one session's note apart from another's", async () => {
    const notes = new IdleCompactionStore(new MemoryFiles(), PATHS);
    await notes.note('alpha', AT, READY);
    assert.equal(await notes.take('beta'), undefined);
    assert.deepEqual(await notes.take('alpha'), READY);
  });

  it('removes a note, as a compaction inside a turn or the session end does, and says whether there was one', async () => {
    const notes = new IdleCompactionStore(new MemoryFiles(), PATHS);
    await notes.note('alpha', AT, READY);
    assert.equal(await notes.remove('alpha', () => true), true);
    assert.equal(await notes.remove('alpha', () => true), false);
    assert.equal(await notes.take('alpha'), undefined);
  });

  it('reads a damaged note, one in another format or one of a tab inside a turn as none, and still removes it', async () => {
    const files = new MemoryFiles();
    const notes = new IdleCompactionStore(files, PATHS);
    const tab = (fields: Record<string, unknown>): string => JSON.stringify({ v: IDLE_COMPACTION_FORMAT, at: AT, tab: { ...READY, ...fields } });
    const damaged = [
      'not json\n',
      '{}\n',
      `{"v":${IDLE_COMPACTION_FORMAT + 1},"at":"${AT}","tab":${JSON.stringify(READY)}}\n`,
      `{"v":${IDLE_COMPACTION_FORMAT},"at":"later","tab":${JSON.stringify(READY)}}\n`,
      `{"v":${IDLE_COMPACTION_FORMAT},"at":"${AT}"}\n`,
      `{"v":${IDLE_COMPACTION_FORMAT},"at":"${AT}","tab":"ready"}\n`,
      tab({ state: 'working' }),
      tab({ state: 'sleeping' }),
      tab({ state: 7 }),
      tab({ kind: 'shout' }),
      tab({ kind: undefined }),
      tab({ text: 3 }),
      tab({ task: undefined }),
    ];
    for (const text of damaged) {
      await files.write(NOTE, text);
      assert.equal(await notes.take('alpha'), undefined, text);
      assert.equal(await files.read(NOTE), undefined, text);
    }
  });
});
