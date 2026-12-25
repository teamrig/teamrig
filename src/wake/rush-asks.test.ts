import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BurstLog } from '../budget/burst-log.ts';
import type { Burst } from '../budget/burst-record.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { testTask } from '../testing/task.ts';
import { WakeAsks } from './asks.ts';
import { rushGoalOf, rushWakeNote, wakeForRush, type RoutedLine } from './rush-asks.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');
const MINUTE = 60_000;
const BURSTS = '/kit/teams/app/state/usage/bursts.jsonl';
const ASKS = '/kit/teams/app/state/wake-asks';
const LINE: RoutedLine = { to: 'bravo', from: 'alpha', text: 'T1 is yours', at: NOW };
const GOAL_TASK = testTask({ goals: ['PROD'] });

function burst(kind: Burst['kind'], at = NOW - MINUTE): Burst {
  return { kind, sessions: ['alpha'], helpers: 2, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 60 * MINUTE, tasks: [], ...(kind === 'rush' ? { goal: 'PROD' } : {}), reason: 'ship PROD', by: 'lead', at };
}

async function teamWith(files: MemoryFiles, bursts: readonly Burst[]): Promise<{ readonly files: MemoryFiles; readonly bursts: string }> {
  for (const record of bursts) {
    await new BurstLog(files, BURSTS).append(record);
  }
  return { files, bursts: BURSTS };
}

async function asksOf(files: MemoryFiles): Promise<readonly string[]> {
  return (await new WakeAsks(files, ASKS).read('bravo')).map((stored) => stored.ask?.text ?? 'damaged');
}

/** Files whose every exclusive create fails, as a full or read-only disk would. */
class FullDisk extends MemoryFiles {
  override async createExclusive(): Promise<boolean> {
    throw new Error('disk full');
  }
}

describe('rushGoalOf', () => {
  it('names the goal only for a task tagged with it', () => {
    assert.equal(rushGoalOf('PROD', GOAL_TASK), 'PROD');
    assert.equal(rushGoalOf('PROD', testTask({ goals: ['GH'] })), undefined);
    assert.equal(rushGoalOf(undefined, GOAL_TASK), undefined);
  });
});

describe('wakeForRush (T2839)', () => {
  it('posts a wake ask for goal work of the rush in force', async () => {
    const files = new MemoryFiles();
    const wake = await wakeForRush(await teamWith(files, [burst('rush')]), { wakeAsks: ASKS, wakeEnabled: true }, GOAL_TASK, LINE);
    assert.deepEqual(wake, { kind: 'woken', goal: 'PROD' });
    assert.deepEqual(await asksOf(files), ['T1 is yours']);
  });

  it('posts nothing for other work, outside a rush, after it ends, or to a team with wakes off', async () => {
    const cases: readonly [string, readonly Burst[], ReturnType<typeof testTask>, boolean][] = [
      ['work off the goal', [burst('rush')], testTask({ goals: ['GH'] }), true],
      ['no burst', [], GOAL_TASK, true],
      ['a surplus burst', [burst('surplus')], GOAL_TASK, true],
      ['an ended rush', [burst('rush', NOW - 120 * MINUTE)], GOAL_TASK, true],
      ['wakes off', [burst('rush')], GOAL_TASK, false],
    ];
    for (const [label, bursts, task, wakeEnabled] of cases) {
      const files = new MemoryFiles();
      assert.deepEqual(await wakeForRush(await teamWith(files, bursts), { wakeAsks: ASKS, wakeEnabled }, task, LINE), { kind: 'none' }, label);
      assert.deepEqual(await asksOf(files), [], label);
    }
  });

  it('returns an ask it could not post, never throws', async () => {
    const files = new FullDisk();
    const wake = await wakeForRush(await teamWith(files, [burst('rush')]), { wakeAsks: ASKS, wakeEnabled: true }, GOAL_TASK, LINE);
    assert.deepEqual(wake, { kind: 'failed', goal: 'PROD', error: 'disk full' });
  });
});

describe('rushWakeNote', () => {
  it('says who is woken and why, or how to wake it by hand', () => {
    assert.equal(rushWakeNote({ kind: 'none' }, 'bravo', 'T1'), undefined);
    assert.equal(rushWakeNote({ kind: 'woken', goal: 'PROD' }, 'bravo', 'T1'), 'NOTE bravo is woken at once for T1: rush on PROD');
    assert.equal(
      rushWakeNote({ kind: 'failed', goal: 'PROD', error: 'disk full' }, 'bravo', 'T1'),
      "WARN bravo's wake for T1 (rush on PROD) could not be asked (disk full): its line is posted; wake it with --wake now",
    );
  });
});
