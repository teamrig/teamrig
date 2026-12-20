import { resolve } from 'node:path';
import type { KitConfig } from '../config/types.ts';
import { teamPlace } from '../delivery/places.ts';
import { rewireStaleHelper } from '../worktree/credential-helper.ts';
import { helperRequestOf } from './git-helper-request.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** What a session start says of git's credential helpers: a line per repository re-wired, a warning per one that could not be. */
export interface HelperRewires {
  readonly lines: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Re-wires git's credential helper in each repository of the team's delivery.repos whose own config still holds a
 * teamrig helper line naming another script than the one `worktree add` names now (worktree/credential-helper.ts
 * `rewireStaleHelper`), as a line an older version wrote naming its own folder, which the update removed (#3693).
 * Run at each session start, before any fetch or push of the block. Reads only each repository's own config: no key,
 * no network. A repository with no teamrig line, or one already current, says nothing.
 */
export async function rewireTeamHelpers(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<HelperRewires> {
  const lines: string[] = [];
  const warnings: string[] = [];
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
