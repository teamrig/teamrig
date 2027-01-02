import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles } from '../testing/memory-files.ts';
import { LeadTurnStore } from './lead-turn.ts';

const PATH = '/team/state/lead-turn.jsonl';

/** A record over `files`, whose turn of `tab-1` named T1 and T2. */
async function startedOn(files: MemoryFiles): Promise<LeadTurnStore> {
  const store = new LeadTurnStore(files, PATH);
  await store.start('tab-1', ['T1', 'T2']);
  return store;
}

describe("the lead's turn record", () => {
  it('ranks each call among those of its own kind, and gives the tasks the prompt named', async () => {
    const store = await startedOn(new MemoryFiles());
    assert.deepEqual(await store.add('tab-1', 'edit', 'e1'), { rank: 1, tasks: ['T1', 'T2'] });
    assert.equal((await store.add('tab-1', 'search', 's1'))?.rank, 1);
    assert.equal((await store.add('tab-1', 'edit', 'e2'))?.rank, 2);
    assert.equal((await store.add('tab-1', 'search', 's2'))?.rank, 2);
  });

  it('starts afresh at each prompt', async () => {
    const files = new MemoryFiles();
    const store = await startedOn(files);
    await store.add('tab-1', 'edit', 'e1');
    await store.start('tab-1', []);
    assert.deepEqual(await store.add('tab-1', 'edit', 'e2'), { rank: 1, tasks: [] });
    assert.doesNotMatch(files.get(PATH) ?? '', /e1/);
  });

  it('gives exactly one of two parallel calls the first place', async () => {
    /** Holds both appends until both calls have made theirs, so each reads the other's line too. */
    class BothAppended extends MemoryFiles {
      private waiting = 2;
      private open: () => void = () => undefined;
      private readonly both = new Promise<void>((resolve) => {
        this.open = resolve;
      });

      override async append(path: string, text: string): Promise<void> {
        await super.append(path, text);
        this.waiting -= 1;
        if (this.waiting === 0) {
          this.open();
        }
        await this.both;
      }
    }
    const store = await startedOn(new BothAppended());
    const places = await Promise.all([store.add('tab-1', 'edit', 'e1'), store.add('tab-1', 'edit', 'e2')]);
    assert.deepEqual(places.map((place) => place?.rank).sort(), [1, 2]);
  });

  it('writes nothing for another host session, or with no turn started', async () => {
    const files = new MemoryFiles();
    assert.equal(await new LeadTurnStore(files, PATH).add('tab-1', 'edit', 'e1'), undefined);
    assert.deepEqual(files.paths(), []);
    const store = await startedOn(files);
    const before = files.get(PATH);
    assert.equal(await store.add('tab-2', 'edit', 'e1'), undefined);
    assert.equal(files.get(PATH), before);
  });

  it('reads a damaged record or one of another format as none', async () => {
    for (const text of ['{"v":1,"sess', '{"v":2,"session":"tab-1","tasks":[]}\n', '']) {
      const files = new MemoryFiles({ [PATH]: text });
      assert.equal(await new LeadTurnStore(files, PATH).add('tab-1', 'edit', 'e1'), undefined, text);
      assert.equal(files.get(PATH), text);
    }
  });

  it('gives no place to a call whose turn a new prompt ended in between', async () => {
    /** A new prompt starts the record afresh right after the call's line is appended. */
    class PromptedBetween extends MemoryFiles {
      override async append(path: string, text: string): Promise<void> {
        await super.append(path, text);
        await new LeadTurnStore(this, PATH).start('tab-1', []);
      }
    }
    assert.equal(await (await startedOn(new PromptedBetween())).add('tab-1', 'edit', 'e1'), undefined);
  });
});
