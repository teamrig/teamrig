import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeBurst,
  activeRush,
  burstsOver,
  isBurst,
  isBurstKind,
  isBurstOver,
  isRush,
  RUSH_STOP_REASON,
  rushPastStop,
  type Burst,
  type BurstEnd,
} from './burst-record.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2030-01-08T10:00:00Z');
const ENDS_AT = Date.parse('2030-01-09T00:00:00Z');

function burst(overrides: Partial<Burst> = {}): Burst {
  return {
    kind: 'surplus',
    sessions: ['alpha', 'bravo'],
    helpers: 3,
    hires: 0,
    dailyPct: 19.75,
    stopPct: 99.5,
    endsAt: ENDS_AT,
    tasks: [],
    reason: 'week-end surplus',
    approvedBy: 'owner',
    by: 'lead',
    at: NOW,
    ...overrides,
  };
}

function end(burstAt: number, at: number): BurstEnd {
  return { kind: 'end', burstAt, reason: 'done early', by: 'lead', at };
}

describe('activeBurst and burstsOver', () => {
  const first = burst({ at: NOW - 30 * HOUR, endsAt: NOW - 20 * HOUR });
  const second = burst({ at: NOW - HOUR });

  it('is the newest burst started by now, until its time, its stop % or the lead ends it', () => {
    assert.deepEqual(activeBurst([first, second], NOW, 70), second);
    assert.equal(activeBurst([first, second], NOW - 2 * HOUR, 70), undefined);
    assert.equal(activeBurst([first, second], ENDS_AT, 70), undefined);
    assert.equal(activeBurst([first, second], NOW, 99.5), undefined);
    assert.deepEqual(activeBurst([first, second], NOW, undefined), second);
    assert.equal(activeBurst([first, second, end(second.at, NOW - 1)], NOW, 70), undefined);
    assert.deepEqual(activeBurst([first, second, end(second.at, NOW + 1)], NOW, 70), second);
    assert.deepEqual(activeBurst([first, second, end(first.at, NOW - 1)], NOW, 70), second);
    assert.equal(activeBurst([], NOW, 70), undefined);
  });

  it('lists every burst over at now, so its hires are due to retire', () => {
    assert.deepEqual([...burstsOver([first, second], NOW, 70)], [first.at]);
    assert.deepEqual([...burstsOver([first, second, end(second.at, NOW)], NOW, 70)], [first.at, second.at]);
    assert.deepEqual([...burstsOver([first, second], NOW, 99.5)], [first.at, second.at]);
  });

  it('is a rush in force only when the burst in force is a rush with its goal', () => {
    const rush = burst({ kind: 'rush', goal: 'PROD', stopPct: 90, at: NOW - HOUR });
    assert.deepEqual(activeRush([first, rush], NOW, 70), rush);
    assert.equal(activeRush([first, second], NOW, 70), undefined);
    assert.equal(activeRush([first, rush, end(rush.at, NOW - 1)], NOW, 70), undefined);
    assert.equal(activeRush([burst({ kind: 'rush', at: NOW - HOUR })], NOW, 70), undefined);
    assert.equal(isRush(rush), true);
    assert.equal(isRush(second), false);
  });

  it('finds the rush the log holds in force past its stop %, which the hook ends', () => {
    const rush = burst({ kind: 'rush', goal: 'PROD', stopPct: 90, at: NOW - HOUR });
    assert.deepEqual(rushPastStop([rush], NOW, 90), rush);
    assert.equal(rushPastStop([rush], NOW, 89.9), undefined);
    assert.equal(rushPastStop([rush, end(rush.at, NOW - 1)], NOW, 95), undefined);
    assert.equal(rushPastStop([second], NOW, 99.5), undefined);
    assert.match(RUSH_STOP_REASON, /stop %/);
  });

  it('tells a burst from an end, and a kind from anything else', () => {
    assert.equal(isBurst(first), true);
    assert.equal(isBurst(end(first.at, NOW)), false);
    assert.equal(isBurstOver(second, [], NOW, undefined), false);
    assert.equal(isBurstKind('deadline'), true);
    assert.equal(isBurstKind('end'), false);
  });
});
