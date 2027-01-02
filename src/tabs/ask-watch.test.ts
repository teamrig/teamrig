import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { ASK_PROOF_MS, ASK_WATCH_LEASE_MS, ASKS_RECHECK_MS, AskWatchStore, nextAskWatch, provenAsks, type AskProcesses, type AskProof, type AskWatch, type ProvenAsks } from './ask-watch.ts';
import type { AskingTab } from './needs-you.ts';

const PATH = '/team/state/needs-you-watch.json';
const SINCE = '2030-01-08T10:00:00.000Z';
const BEGAN = Date.parse(SINCE);
const BRAVO: AskingTab = { session: 'bravo', state: 'waiting', kind: 'permission', text: 'Bash: ls', task: null, pid: 7100, since: SINCE };
const LEAD: AskingTab = { ...BRAVO, session: 'lead', kind: 'question', text: 'Friday or Monday?', pid: 7200 };
const FREE: AskWatch = { holder: null, until: 0, proofs: new Map() };

/** The system's processes: `running` are there, those in `others` run some other program; each look at one is recorded. */
class Processes implements AskProcesses {
  readonly looked: number[] = [];
  private readonly running: ReadonlySet<number>;
  private readonly others: ReadonlySet<number>;

  constructor(running: readonly number[], others: readonly number[] = []) {
    this.running = new Set(running);
    this.others = new Set(others);
  }

  alive(pid: number): boolean {
    return this.running.has(pid);
  }

  async runsSession(pid: number): Promise<boolean> {
    this.looked.push(pid);
    return !this.others.has(pid);
  }
}

function proof(need: AskingTab, provedAt: number): AskProof {
  assert.ok(need.pid !== null, `${need.session} names a process`);
  return { pid: need.pid, since: need.since, provedAt };
}

function watchOf(proofs: readonly (readonly [string, AskProof])[], holder: string | null = null, until = 0): AskWatch {
  return { holder, until, proofs: new Map(proofs) };
}

function sessions(proven: ProvenAsks): readonly string[] {
  return proven.live.map((need) => need.session);
}

describe('provenAsks', () => {
  it('takes a young ask by its own beginning, and looks at no process', async () => {
    const processes = new Processes([7100, 7200]);
    const proven = await provenAsks([BRAVO, LEAD], FREE, 'alpha', processes, BEGAN + ASK_PROOF_MS - 1);
    assert.deepEqual(proven.live, [BRAVO, LEAD]);
    assert.deepEqual([...proven.proofs], [['bravo', proof(BRAVO, BEGAN)], ['lead', proof(LEAD, BEGAN)]]);
    assert.deepEqual(processes.looked, []);
  });

  it('looks at an old ask once, then keeps the answer for the proof time', async () => {
    const processes = new Processes([7100]);
    const at = BEGAN + ASK_PROOF_MS;
    const first = await provenAsks([BRAVO], FREE, 'alpha', processes, at);
    assert.deepEqual([...first.proofs], [['bravo', proof(BRAVO, at)]]);
    assert.deepEqual(processes.looked, [7100]);
    const kept = await provenAsks([BRAVO], watchOf([...first.proofs]), 'alpha', processes, at + ASK_PROOF_MS - 1);
    assert.deepEqual([...kept.proofs], [...first.proofs], 'the proof keeps its time, so it runs out');
    assert.deepEqual(processes.looked, [7100]);
    await provenAsks([BRAVO], watchOf([...kept.proofs]), 'alpha', processes, at + ASK_PROOF_MS);
    assert.deepEqual(processes.looked, [7100, 7100]);
  });

  it('takes no proof of another ask or another process of the same session', async () => {
    const at = BEGAN + ASK_PROOF_MS;
    for (const other of [{ ...proof(BRAVO, at), pid: 7101 }, { ...proof(BRAVO, at), since: '2030-01-08T09:00:00.000Z' }]) {
      const processes = new Processes([7100]);
      await provenAsks([BRAVO], watchOf([['bravo', other]]), 'alpha', processes, at);
      assert.deepEqual(processes.looked, [7100], JSON.stringify(other));
    }
  });

  it('drops an ask whose process is gone or runs another program', async () => {
    const at = BEGAN + ASK_PROOF_MS;
    const gone = new Processes([7200]);
    assert.deepEqual(sessions(await provenAsks([BRAVO, LEAD], watchOf([['bravo', proof(BRAVO, at)]]), 'alpha', gone, at)), ['lead']);
    assert.deepEqual(gone.looked, [7200], 'a process that is gone is not looked at');
    const reused = await provenAsks([BRAVO, LEAD], FREE, 'alpha', new Processes([7100, 7200], [7100]), at);
    assert.deepEqual([sessions(reused), [...reused.proofs.keys()]], [['lead'], ['lead']]);
  });

  it("keeps an ask that names no process, and the looking tab's own, unlooked", async () => {
    const at = BEGAN + 2 * ASK_PROOF_MS;
    const unnamed: AskingTab = { ...BRAVO, pid: null };
    const processes = new Processes([]);
    const proven = await provenAsks([unnamed, LEAD], FREE, 'lead', processes, at);
    assert.deepEqual(proven.live, [unnamed, LEAD]);
    assert.deepEqual([...proven.proofs], [['lead', proof(LEAD, at)]]);
    assert.deepEqual(processes.looked, []);
  });

  it('looks at the process when the ask or its proof lies ahead of a clock that was set back', async () => {
    const processes = new Processes([7100]);
    await provenAsks([BRAVO], FREE, 'alpha', processes, BEGAN - 1);
    await provenAsks([BRAVO], watchOf([['bravo', proof(BRAVO, BEGAN + 2)]]), 'alpha', processes, BEGAN + 1);
    assert.deepEqual(processes.looked, [7100, 7100]);
  });
});

describe('nextAskWatch', () => {
  const now = BEGAN + 1000;
  const proofs: readonly (readonly [string, AskProof])[] = [['bravo', proof(BRAVO, BEGAN)]];
  const running: ProvenAsks = { live: [BRAVO], proofs: new Map(proofs) };
  const ended: ProvenAsks = { live: [], proofs: new Map() };

  it('has a tab that shows an ask take a free watch, and renew its own', () => {
    const taken = { write: watchOf(proofs, 'alpha', now + ASK_WATCH_LEASE_MS), ended: [], recheckAt: now + ASKS_RECHECK_MS };
    assert.deepEqual(nextAskWatch(FREE, [BRAVO], running, 'alpha', true, now), taken);
    assert.deepEqual(nextAskWatch(watchOf(proofs, 'alpha', now + 1), [BRAVO], running, 'alpha', true, now), taken);
  });

  it('has a tab beside a held watch look again only once that watch would have run out, and write nothing', () => {
    const held = watchOf(proofs, 'lead', now + 1);
    assert.deepEqual(nextAskWatch(held, [BRAVO], running, 'alpha', true, now), { write: undefined, ended: [], recheckAt: held.until + ASKS_RECHECK_MS });
  });

  it('has a tab take a watch that ran out, and one set further on than a lease by a clock since set back', () => {
    for (const until of [now, now + ASK_WATCH_LEASE_MS + 1]) {
      const step = nextAskWatch(watchOf(proofs, 'lead', until), [BRAVO], running, 'alpha', true, now);
      assert.deepEqual([step.write?.holder, step.recheckAt], ['alpha', now + ASKS_RECHECK_MS], String(until));
    }
  });

  it("lets a tab's own watch go once it shows no ask, and leaves another tab's", () => {
    assert.deepEqual(nextAskWatch(watchOf([], 'alpha', now + 1), [], ended, 'alpha', false, now), { write: FREE, ended: [], recheckAt: null });
    assert.deepEqual(nextAskWatch(watchOf([], 'lead', now + 1), [], ended, 'alpha', false, now), { write: undefined, ended: [], recheckAt: null });
    assert.deepEqual(nextAskWatch(FREE, [], ended, 'alpha', false, now), { write: undefined, ended: [], recheckAt: null });
  });

  it('tells of an ask that ended once, whichever tab finds it', () => {
    const own = nextAskWatch(watchOf(proofs, 'alpha', now + 1), [BRAVO], ended, 'alpha', false, now);
    assert.deepEqual(own, { write: FREE, ended: ['bravo'], recheckAt: null });
    const beside = nextAskWatch(watchOf(proofs, 'lead', now + 1), [BRAVO], ended, 'alpha', false, now);
    assert.deepEqual(beside, { write: watchOf([], 'lead', now + 1), ended: ['bravo'], recheckAt: null }, "the other tab's watch stands");
    assert.deepEqual(nextAskWatch(beside.write ?? FREE, [BRAVO], ended, 'alpha', false, now), { write: undefined, ended: [], recheckAt: null });
  });
});

describe('AskWatchStore', () => {
  it('reads back the watch it wrote', async () => {
    const store = new AskWatchStore(new MemoryFiles(), PATH);
    const watch = watchOf([['bravo', proof(BRAVO, BEGAN)], ['lead', proof(LEAD, BEGAN + 1)]], 'alpha', BEGAN + ASK_WATCH_LEASE_MS);
    await store.write(watch);
    assert.deepEqual(await store.read(), watch);
    await store.write(FREE);
    assert.deepEqual(await store.read(), FREE);
  });

  it('reads a missing or damaged file as a free watch, and leaves out a damaged proof', async () => {
    const files = new MemoryFiles();
    const store = new AskWatchStore(files, PATH);
    assert.deepEqual(await store.read(), FREE);
    for (const text of ['{"holder":"alp', '[]', '{"holder":"alpha"}']) {
      await files.write(PATH, text);
      assert.deepEqual(await store.read(), FREE, text);
    }
    const kept = proof(BRAVO, BEGAN);
    await files.write(PATH, JSON.stringify({ holder: 'alpha', until: 5, proofs: { bravo: kept, lead: { ...kept, pid: '7200' }, delta: 7 } }));
    assert.deepEqual(await store.read(), watchOf([['bravo', kept]], 'alpha', 5));
  });
});
