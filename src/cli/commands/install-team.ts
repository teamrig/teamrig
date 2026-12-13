import type { KitConfig } from '../../config/types.ts';
import type { TeamPaths } from '../../core/home.ts';
import { lookForTeam, openTeamKit, requireConfig } from '../kit.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';

/**
 * The team an install step's run stands in, its config and folders; or why there is none. None is no failure: install
 * usually runs before any team is made, so a step that needs a team prints `why` in a NOTE and changes nothing.
 */
export type InstallTeam =
  | { readonly name: string; readonly config: KitConfig; readonly paths: Pick<TeamPaths, 'home'>; readonly why?: undefined }
  | { readonly why: string };

export async function installTeam(runtime: CliRuntime): Promise<InstallTeam> {
  const found = await lookForTeam(runtime);
  switch (found.kind) {
    case 'none':
      return { why: 'no team here' };
    case 'broken':
      return { why: `${found.from} ${found.problem}` };
    case 'team':
      try {
        const kit = await openTeamKit(runtime);
        return { name: found.team, config: requireConfig(kit, runtime, 'read'), paths: kit.paths };
      } catch (error) {
        if (error instanceof RefusedError) {
          return { why: `team ${found.team} is left out (${error.message})` };
        }
        throw error;
      }
  }
}
