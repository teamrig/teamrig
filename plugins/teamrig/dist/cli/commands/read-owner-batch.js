import { formatAddress } from "../../core/address.js";
import { SecretScanner } from "../../core/secrets.js";
import { waitsOfTeams } from "../../decisions/batch.js";
import { ownerBatchBody } from "../../interface/index.js";
import { layoutPaths } from "../../register/layout.js";
import { NO_TASKS_ELSEWHERE } from "../../register/tree.js";
import { ownerBatchOf } from "../owner-batch.js";
import { teamRanking } from "../team-ranking.js";
import { elsewhereOf, planStampsOf } from "./read-plan.js";
import { stampsOf, workingSetOf } from "./read-source.js";
/**
 * `owner-batch`: the owner's batch that holds the team's waits on the owner, as `teamrig decisions` reads it: for a
 * root team its own register and every register under it, for a team under the root only its own and its teams'
 * waits of the root's batch. It reads what the plan reads (the batch asks each register's waits in plan order) and
 * every tree team's record of the batches its lead asked and its meetings, which say which waits were asked.
 *
 * Its revision covers those files by their stamps, never the clock; `validUntil` tells a reader when to ask again
 * with no file moved. `--owner` serves only that session's waits, in the same groups and order.
 */
export function ownerBatchSource(scope) {
    const { runtime, kit, config } = scope;
    const team = kit.paths.team;
    return {
        async parts() {
            const loaded = await scope.tree();
            const kept = [...loaded.teams.values()].map((other) => other.kit.paths);
            return {
                document: 'owner-batch',
                args: [
                    ['team', team],
                    ['owner', scope.owner],
                ],
                stamps: [...(await planStampsOf(scope)), ...(await stampsOf(runtime, kept.flatMap((paths) => [paths.decisionsAsked, paths.meeting])))],
            };
        },
        async build() {
            const now = runtime.clock.now();
            const register = await workingSetOf(runtime, kit.paths, layoutPaths(kit.paths.events));
            const loaded = await scope.tree();
            const elsewhere = await elsewhereOf(runtime, loaded, team);
            const ranking = await teamRanking(runtime, kit.paths, config, register.tasks.values());
            // Judged without the tree's other registers, a wait could be served as freeing a task whose need there is open: none is served then.
            const tasks = elsewhere.tasks === null ? new Map() : register.tasks;
            const own = { team, config, paths: kit.paths, tasks, elsewhere: elsewhere.tasks ?? NO_TASKS_ELSEWHERE, ranking };
            const { batch, askedBy } = await ownerBatchOf(runtime, own, loaded, now);
            const held = askedBy === undefined ? batch : waitsOfTeams(batch, [team, ...loaded.tree.descendantsOf(team)]);
            const body = ownerBatchBody({
                batch: scope.owner === null ? held : ofOwner(held, scope.owner),
                askedBy: askedBy === undefined ? null : formatAddress(askedBy),
                now,
                shapes: new SecretScanner(config.register.secretPatterns),
            });
            return { body, problems: [...register.problems, ...(elsewhere.problem === null ? [] : [elsewhere.problem])] };
        },
    };
}
/** The batch's waits of session `owner` alone, its trigger and times kept: `--owner` filters what is served, nothing else. */
function ofOwner(batch, owner) {
    const mine = (waits) => waits.filter((wait) => wait.task.owner === owner);
    return { ...batch, pending: mine(batch.pending), overdue: mine(batch.overdue), weekly: mine(batch.weekly), dedicated: mine(batch.dedicated), later: mine(batch.later) };
}
