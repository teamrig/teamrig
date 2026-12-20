import type { ShippedHost } from '../../composition/host-ports.ts';
import type { AutoModeFacts } from '../../automode/lines.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { cliShimPaths } from '../../restore/cli-launcher.ts';
import { lookForTeam } from '../kit.ts';
import { RefusedError, EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { factsOf, installPlanner, noteLines, permissionsChangeOf, writePermissionsChange } from './automode.ts';
import { hostPresence, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s auto mode step: each chosen AI CLI on this machine that keeps permission rules gets teamrig's
 * allow rules synced and, where it pins programs, `teamrig` pinned to the kit home's launchers, as `automode install`
 * does for the running one. A team's own trusted routes join only when the run stands in a team whose config reads:
 * install usually runs before any team is made, and the rules and pins are shared by every team on the machine. A host
 * that keeps no rules says n/a with its reason. The hosts are planned and written one after the other, as the allow
 * record every sync reads is one file keyed by settings path; without `write` nothing is written.
 */
export async function autoModeStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP auto mode');
  const team = await teamFacts(runtime);
  const launchers = cliShimPaths(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
  const outcomes: HostOutcome[] = [];
  let routesLeftOut = false;
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind === 'absent') {
      continue;
    }
    const { permissions } = ports;
    if (isUnsupported(permissions)) {
      outcomes.push({ lines: [`n/a ${shipped.name}: ${permissions.notice}`], failed: false });
      continue;
    }
    routesLeftOut ||= team.facts === undefined && permissions.routes !== undefined;
    const routed = team.facts !== undefined && permissions.routes !== undefined;
    outcomes.push(await hostOutcome(runtime, shipped.name, write, routed ? team.facts : undefined, () =>
      permissionsChangeOf(runtime, permissions.document, installPlanner(permissions, team.facts, launchers)),
    ));
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED auto mode: no AI CLI was found on this machine'], failed: false });
  }
  if (routesLeftOut) {
    outcomes.push({ lines: [`NOTE ${team.why}; a team's own trusted routes come with ${KIT_NAME} automode install --yes in its project`], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

/** The facts of the team the run stands in, or why there are none: none is no failure, as install makes no team. */
type TeamFacts = { readonly facts: AutoModeFacts; readonly why?: undefined } | { readonly facts?: undefined; readonly why: string };

async function teamFacts(runtime: CliRuntime): Promise<TeamFacts> {
  const found = await lookForTeam(runtime);
  switch (found.kind) {
    case 'none':
      return { why: "no team here, so only teamrig's allow rules are synced" };
    case 'broken':
      return { why: `${found.from} ${found.problem}, so only teamrig's allow rules are synced` };
    case 'team':
      try {
        return { facts: await factsOf(runtime) };
      } catch (error) {
        if (error instanceof RefusedError) {
          return { why: `team ${found.team}'s lines are left out (${error.message}), so only teamrig's allow rules are synced` };
        }
        throw error;
      }
  }
}

async function hostOutcome(
  runtime: CliRuntime,
  name: string,
  write: boolean,
  routedFacts: AutoModeFacts | undefined,
  plan: () => ReturnType<typeof permissionsChangeOf>,
): Promise<HostOutcome> {
  try {
    const change = await plan();
    const where = change.target.settingsPath;
    const what = routedFacts === undefined ? "teamrig's allow rules" : `team ${routedFacts.team}'s lines and teamrig's allow rules`;
    const notes = noteLines(change.notices).map((line) => `  ${line}`);
    if (change.next === undefined) {
      if (write) {
        await writePermissionsChange(runtime, change);
      }
      return { lines: [`UNCHANGED ${name}: ${what} are already in ${where}`, ...notes], failed: false };
    }
    const steps = change.lines.map((line) => `  ${line}`);
    if (!write) {
      return { lines: [`PREVIEW nothing written (add --yes to write) ${name}: ${what} join ${where}`, ...steps, ...notes], failed: false };
    }
    const backup = await writePermissionsChange(runtime, change);
    const kept = backup === undefined ? '' : `; the old settings file is at ${backup}`;
    return { lines: [`INSTALLED ${name}: ${what} are in ${where}${kept}`, ...steps, ...notes], failed: false };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { lines: [`FAILED ${name}: ${error.message}`], failed: true };
    }
    throw error;
  }
}
