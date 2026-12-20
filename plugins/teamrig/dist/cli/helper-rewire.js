import { resolve } from 'node:path';
import { teamPlace } from "../delivery/places.js";
import { rewireStaleHelper } from "../worktree/credential-helper.js";
import { helperRequestOf } from "./git-helper-request.js";
/**
 * Re-wires git's credential helper in each repository of the team's delivery.repos whose own config still holds a
 * teamrig helper line naming another script than the one `worktree add` names now (worktree/credential-helper.ts
 * `rewireStaleHelper`), as a line an older version wrote naming its own folder, which the update removed (#3693).
 * Run at each session start, before any fetch or push of the block. Reads only each repository's own config: no key,
 * no network. A repository with no teamrig line, or one already current, says nothing.
 */
export async function rewireTeamHelpers(runtime, kit, config) {
    const lines = [];
    const warnings = [];
    for (const repo of Object.values(config.delivery.repos)) {
        const mainDir = resolve(teamPlace(kit.paths, repo.mainCheckout));
        const end = rewireStaleHelper(await helperRequestOf(runtime, mainDir), runtime.worktrees.git);
        switch (end.kind) {
            case 'wired':
                lines.push(`OK ${end.line}`);
                break;
            case 'skipped':
                break;
            case 'refused':
                warnings.push(`git's credential helper in ${mainDir} names an old teamrig and was left as it was, REFUSED: ${end.why}`);
                break;
            case 'failed':
                warnings.push(`git's credential helper in ${mainDir} names an old teamrig: ${end.why}`);
                break;
        }
    }
    return { lines, warnings };
}
