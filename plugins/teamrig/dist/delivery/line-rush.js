import { BurstLog } from "../budget/burst-log.js";
import { activeRush } from "../budget/burst-record.js";
import { rushGoalOf } from "../wake/rush-asks.js";
/**
 * The team's rush in force for the line (T2839), read from its bursts log at each call, so a rush started or ended
 * while a step waits moves that step at its next read. A task serves the rush as routed asks test it
 * (`rushGoalOf`), so a rush means the same work to a wake and to the line.
 */
export function burstRushOf(files, bursts, clock) {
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
