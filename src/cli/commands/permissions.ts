import { join } from 'node:path';
import { KIT_NAME } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { TrimMode } from '../../permissions/allow-rules.ts';
import { keepListOf } from '../../permissions/allow-sync.ts';
import { planLine, totalLine, writeLine } from '../../permissions/report.ts';
import { applyTrim, backupStamp, ownerStateDir, planScope, rewritesOf } from '../../permissions/trim.ts';
import { teamSettingsScope } from '../allow-scope.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { hostNameOf, pathsOf, permissionsOf } from '../host.ts';
import { openTeamKit, projectFolder, requireConfig } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `permissions trim [--all] [--yes]`: remove the local allow rules off the team's `permissions.keepAllow` from the
 * host's settings the team's sessions run under (src/cli/allow-scope.ts; a host whose folders teamrig does not know
 * refuses with its own reason, as there is no file to trim; one that keeps no allow rule teamrig rewrites says so and
 * succeeds). By default only the rules that approve
 * a whole tool or a program with any arguments, or hold a credential (one of the team's secret shapes), go; `--all`
 * removes every rule off the list. It names each file and
 * counts its rules by class, never printing a rule. Without --yes it writes nothing; with it, each old file goes first
 * to `<the person's state folder>/teamrig/permissions-backups/<UTC second>/` with a manifest, outside the kit home
 * every session reads. Changing permissions is an owner gate, so the owner runs it with --yes.
 */

/** The folder under the person's state folder that keeps each trim's old files. */
const BACKUPS = 'permissions-backups';

export async function trim(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const mode: TrimMode = args.switches.has('all') ? 'all' : 'wide';
  const permissions = permissionsOf(runtime);
  // A host whose own allow rules sit where teamrig never rewrites them has nothing to trim: an answer, not a refusal.
  const keep = keepListOf(permissions, config.permissions.keepAllow);
  if (keep === undefined) {
    runtime.out.stdout(`UNCHANGED ${hostNameOf(runtime)} keeps no allow rule ${KIT_NAME} trims`);
    return EXIT.ok;
  }
  const scope = await teamSettingsScope(runtime, pathsOf(runtime), { paths: kit.paths, config, project: await projectFolder(runtime, config) });
  const plans = await planScope(permissions, runtime.files, scope, keep, mode, new SecretScanner(config.register.secretPatterns));
  const lines = plans.flatMap((plan) => planLine(plan) ?? []);
  const what = mode === 'all' ? 'every allow rule' : 'the allow rules that approve a whole tool or program or hold a credential';
  if (rewritesOf(plans).length === 0) {
    runtime.out.stdout(`UNCHANGED no settings file to rewrite holds ${what} off permissions.keepAllow`);
    lines.forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  if (!args.switches.has('yes')) {
    runtime.out.stdout(`PREVIEW nothing written (add --yes to write): removes ${what} off permissions.keepAllow`);
    [...lines, totalLine(plans)].forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  const now = runtime.clock.now();
  const backupDir = join(ownerStateDir(runtime.env, runtime.userHome, runtime.platform), KIT_NAME, BACKUPS, backupStamp(now));
  const written = await applyTrim(permissions, runtime.files, plans, backupDir, now);
  const wrote = written.filter((write) => write.result === 'wrote').length;
  runtime.out.stdout(`WROTE ${wrote} of ${written.length} file(s); their old text and a manifest are in ${backupDir}`);
  written.forEach((write) => runtime.out.stdout(writeLine(write)));
  return wrote === written.length ? EXIT.ok : EXIT.failed;
}
