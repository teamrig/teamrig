import { BurstLog } from '../budget/burst-log.ts';
import { activeRush } from '../budget/burst-record.ts';
import type { Files } from '../core/files.ts';
import type { Clock } from '../core/lock.ts';
import { rushGoalOf } from '../wake/rush-asks.ts';
import type { RushSource } from './line-requests.ts';

/**
 * The team's rush in force for the line (T2839), read from its bursts log at each call, so a rush started or ended
 * while a step waits moves that step at its next read. A task serves the rush as routed asks test it
 * (`rushGoalOf`), so a rush means the same work to a wake and to the line.
 */
export function burstRushOf(files: Files, bursts: string, clock: Clock): RushSource {
  const log = new BurstLog(files, bursts);
  return {
    async current() {
      const rush = activeRush((await log.read()).records, clock.now(), undefined);
      if (rush === undefined) {
        return undefined;
      }
      return { mark: { goal: rush.goal, endsAt: rush.endsAt }, serves: (task) => rushGoalOf(rush.goal, { goals: task.goals ?? [] }) !== undefined };
    },
  };
}
