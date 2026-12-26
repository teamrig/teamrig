import { posix, win32 } from 'node:path';
import { isUnsupported } from '../ports/host/index.ts';
import type { TeamRules } from '../rules/team-rules.ts';
import { hostOf, teamInstructionNamesOf, userHooksHostId } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The instruction files in `folder` (the session's, from its start event) that the team's other hosts (`hosts`, the
 * team's list) read and the run's host cannot, read in the team's order, for a host whose user-hooks port asks for
 * them at start (`instructionsAtStart`, T6158): so one rules file a project keeps reaches every host the team runs.
 * A name the run's host reads itself stays out, as does a file not there. None for any other host, or with no folder.
 */
export async function projectRulesOf(
  runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform' | 'files'>,
  hosts: readonly string[],
  folder: string | undefined,
): Promise<TeamRules[]> {
  const { userHooks } = hostOf(runtime);
  if (folder === undefined || isUnsupported(userHooks) || userHooks.instructionsAtStart !== true) {
    return [];
  }
  const at = { shippedHosts: runtime.shippedHosts, env: runtime.env, platform: runtime.platform, cwd: folder };
  const own = userHooksHostId(runtime, userHooks.host);
  const read = new Set(own === undefined ? [] : teamInstructionNamesOf(at, [own], undefined));
  const join = runtime.platform === 'win32' ? win32.join : posix.join;
  const rules: TeamRules[] = [];
  for (const name of teamInstructionNamesOf(at, hosts, own)) {
    if (read.has(name)) {
      continue;
    }
    const path = join(folder, name);
    const text = await runtime.files.read(path);
    if (text !== undefined) {
      rules.push({ ancestor: undefined, project: name, path, text });
    }
  }
  return rules;
}
