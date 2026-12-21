import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolve } from 'node:path';
import { Roster } from '../config/roster.ts';
import { TimeZone } from '../core/zone.ts';
import type { Task } from '../register/fold.ts';
import { testTask } from '../testing/task.ts';
import { byReopenOrder, heldStepOf, JUDGED_AT_ONCE, mapAtMost, passLineOf, passTotalOf, type JudgedStep, type PassStep, type ReopenWish } from './idle-pass.ts';

const ROSTER = new Roster({ sessions: ['lead', 'alpha', 'bravo'], names: { alpha: 'api' }, roles: { lead: 'lead' } }, 'app');
const APP = resolve('/', 'work', 'app');
const CLOSABLE = {
  record: { claudePid: 8100, hostSession: 'c1', at: '2030-01-08T08:00:00.000Z' },
  claude: { pid: 8100, parentPid: 8000, name: 'claude.exe', commandLine: 'claude --resume c1' },
  heldMb: 1300,
  committedMb: undefined,
  idleMinutes: 75,
  folder: APP,
  resumeStalled: false,
};
const HANDED = { kind: 'handed', tasks: [testTask({ id: 'T5' }), testTask({ id: 'T7' })] } as const;
const DAY_START = { kind: 'day-start', at: Date.parse('2030-01-08T06:00:00.000Z'), tasks: [testTask({ id: 'T2', priority: 3 })] } as const;
const P0 = testTask({ id: 'T12', owner: 'bravo', priority: 0 });
const NEEDED = { kind: 'needed', waiting: [{ task: P0, needs: [testTask({ id: 'T7' })], asks: [{ kind: 'approval', who: 'alpha' }] }] } as const;
const ASKED = { kind: 'asked', asks: [{ from: 'lead', text: 'look now', at: 1000 }], at: 1000 } as const;
const EXEMPTED = { kind: 'exempted', tasks: [testTask({ id: 'T9', priority: 2, exempt: 'import' })] } as const;

function wish(id: string, reopening: ReopenWish['reopening'], top: Task | undefined): ReopenWish {
  return { kind: 'wish', id, reopening, top, project: APP };
}

describe('byReopenOrder', () => {
  it('puts a wish for right-now work before an older urgent line, which still goes before a plain handed task', () => {
    const asked = wish('lead', ASKED, undefined);
    const needed = wish('alpha', NEEDED, P0);
    const handed = wish('bravo', HANDED, testTask({ id: 'T5', priority: 1 }));
    assert.deepEqual([handed, asked, needed].sort(byReopenOrder).map((step) => step.id), ['alpha', 'lead', 'bravo']);
  });

  it('puts a wish whose top task is p0 handed work before an urgent line too', () => {
    const asked = wish('lead', ASKED, undefined);
    const handedP0 = wish('bravo', HANDED, testTask({ id: 'T5', priority: 0 }));
    assert.deepEqual([asked, handedP0].sort(byReopenOrder).map((step) => step.id), ['bravo', 'lead']);
  });

  it('puts a wish for exempted work, whatever its priority, before an urgent line (T7188)', () => {
    const asked = wish('lead', ASKED, undefined);
    const exempted = wish('bravo', EXEMPTED, EXEMPTED.tasks[0]);
    assert.deepEqual([asked, exempted].sort(byReopenOrder).map((step) => step.id), ['bravo', 'lead']);
  });
});

describe('heldStepOf', () => {
  const CLAUSE = 'held by lead until 12:00 UTC: repo move';
  const LABEL = 'api (session alpha)';

  it('keeps a running session it would wake for work, saying the hold and the work (T6838)', () => {
    const step = heldStepOf({ kind: 'wake', id: 'alpha', ids: ['T5', 'T7'], why: 'api has work' }, LABEL, CLAUSE);
    assert.deepEqual(step, { kind: 'keep', id: 'alpha', why: `${LABEL}: ${CLAUSE}; not woken for T5, T7` });
  });

  it('leaves for later a reopen for work, right-now work too, and lets one for urgent lines go (T6838)', () => {
    for (const reopening of [HANDED, NEEDED, DAY_START]) {
      assert.deepEqual(heldStepOf(wish('alpha', reopening, P0), LABEL, CLAUSE), { kind: 'later', id: 'alpha', reopening, why: CLAUSE });
    }
    const asked = wish('alpha', ASKED, undefined);
    assert.equal(heldStepOf(asked, LABEL, CLAUSE), asked);
  });

  it('changes no close, keep or closed step (T6838)', () => {
    const steps: readonly JudgedStep[] = [
      { kind: 'close', id: 'alpha', closable: CLOSABLE, project: APP },
      { kind: 'keep', id: 'alpha', why: 'in a turn' },
      { kind: 'closed', id: 'alpha' },
    ];
    for (const step of steps) {
      assert.equal(heldStepOf(step, LABEL, CLAUSE), step);
    }
  });
});

describe('passLineOf', () => {
  it('names each step with its session and why', () => {
    const lines: readonly [PassStep, string][] = [
      [{ kind: 'close', id: 'alpha', closable: CLOSABLE, project: APP }, 'CLOSE api (session alpha): quiet 75 min, its AI CLI holds 1300 MB'],
      [{ kind: 'close', id: 'alpha', closable: { ...CLOSABLE, committedMb: 2100 }, project: APP }, 'CLOSE api (session alpha): quiet 75 min, its AI CLI holds 1300 MB, 2100 MB committed'],
      [{ kind: 'close', id: 'alpha', closable: { ...CLOSABLE, resumeStalled: true }, project: APP }, 'CLOSE api (session alpha): quiet 75 min, its AI CLI holds 1300 MB; its resume of c1 ran no turn since its reopen, so it reopens fresh'],
      [{ kind: 'keep', id: 'alpha', why: 'api (session alpha) is in a turn' }, 'KEEP api (session alpha) is in a turn'],
      [{ kind: 'reopen', id: 'alpha', reopening: HANDED, project: APP }, 'REOPEN api (session alpha): work handed to it since its close: T5, T7'],
      [{ kind: 'reopen', id: 'bravo', reopening: DAY_START, project: APP }, "REOPEN app-bravo (session bravo): the day's start at 06:00 UTC, with work it can start: T2"],
      [{ kind: 'reopen', id: 'alpha', reopening: NEEDED, project: APP }, 'REOPEN api (session alpha): right-now work of others waiting on it: T12 (p0, owner bravo) waits on your approval, your T7'],
      [{ kind: 'reopen', id: 'bravo', reopening: EXEMPTED, project: APP }, "REOPEN app-bravo (session bravo): exempted work no hold may keep waiting, such as an outside pull request's: T9"],
      [{ kind: 'later', id: 'bravo', reopening: HANDED, why: 'api reopens first, one a pass' }, 'LATER app-bravo (session bravo): work handed to it since its close: T5, T7; api reopens first, one a pass'],
      [{ kind: 'closed', id: 'bravo' }, 'CLOSED app-bravo (session bravo): nothing it can start'],
      [{ kind: 'away', id: 'bravo' }, 'AWAY app-bravo (session bravo): not running, and teamrig did not close it'],
    ];
    for (const [step, line] of lines) {
      assert.equal(passLineOf(step, ROSTER, TimeZone.UTC), line);
    }
  });
});

describe('passTotalOf', () => {
  it('counts the steps by kind and says the pass changed nothing', () => {
    const steps: readonly PassStep[] = [
      { kind: 'keep', id: 'lead', why: 'lead (session lead) holds the lead role: teamrig never closes it' },
      { kind: 'close', id: 'alpha', closable: CLOSABLE, project: APP },
      { kind: 'later', id: 'bravo', reopening: HANDED, why: 'no room' },
    ];
    assert.equal(passTotalOf(steps), 'PASS 3 session(s): 1 to close, 0 to wake, 0 to reopen, 1 to reopen later, 1 kept open, 0 closed, 0 away; nothing changed');
  });
});

describe('mapAtMost (#2901)', () => {
  it(`judges 14 sessions in two rounds of at most ${JUDGED_AT_ONCE}, the verdicts in roster order however the judging ends`, async () => {
    const ids = Array.from({ length: 14 }, (_, index) => `s${index + 1}`);
    const waiting = new Map<string, () => void>();
    let running = 0;
    let most = 0;
    const started: string[] = [];
    const judged = mapAtMost(ids, JUDGED_AT_ONCE, async (id) => {
      started.push(id);
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((done) => waiting.set(id, done));
      running -= 1;
      return `verdict ${id}`;
    });
    await new Promise((settle) => setImmediate(settle));
    assert.deepEqual(started, ids.slice(0, JUDGED_AT_ONCE), 'the first round starts at once, the rest wait for room');
    // The first round ends last to first: each end lets one more start.
    for (const id of ids.slice(0, JUDGED_AT_ONCE).reverse()) {
      waiting.get(id)?.();
      await new Promise((settle) => setImmediate(settle));
    }
    assert.deepEqual(started, ids, 'the second round started as the first ended');
    for (const id of ids.slice(JUDGED_AT_ONCE)) {
      waiting.get(id)?.();
    }
    assert.deepEqual(await judged, ids.map((id) => `verdict ${id}`));
    assert.equal(most, JUDGED_AT_ONCE);
  });

  it('runs one at a time at a limit of 1 or less, and gives nothing for no sessions', async () => {
    const order: string[] = [];
    assert.deepEqual(
      await mapAtMost(['a', 'b'], 0, async (id) => {
        order.push(`start ${id}`);
        await new Promise((settle) => setImmediate(settle));
        order.push(`end ${id}`);
        return id;
      }),
      ['a', 'b'],
    );
    assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b']);
    assert.deepEqual(await mapAtMost([], JUDGED_AT_ONCE, async () => 1), []);
  });
});
