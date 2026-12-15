import { formatIssue } from '../../config/reader.ts';
import { policyLines } from '../../model-range/show.ts';
import { readUserPolicy, userPolicyPath } from '../../model-range/user-policy.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { modelsIfKnown } from '../host.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `policy`: each session's model and effort band from the team config's `policy` rules and the person's own
 * `<kit home>/policy.json`, with the rule each end comes from (T391, slice P2a). Read only: nothing enforces the band
 * yet. What the person's file refuses prints as WARN lines first, as the rules it kept still show.
 */
export async function policy(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const user = await readUserPolicy(runtime.files, kit.paths.kitHome);
  const path = userPolicyPath(kit.paths.kitHome);
  for (const issue of user.issues) {
    runtime.out.stdout(`WARN ${path}: ${formatIssue(issue)}`);
  }
  const lines = policyLines({
    team: kit.paths.team,
    sessions: config.sessions,
    teamRules: config.policy.rules,
    userRules: user.rules,
    models: modelsIfKnown(runtime),
  });
  for (const line of lines) {
    runtime.out.stdout(line);
  }
  return EXIT.ok;
}
