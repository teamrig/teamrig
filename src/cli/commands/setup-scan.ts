import { resolve } from 'node:path';
import { DEFAULT_PERMISSIONS } from '../../config/defaults.ts';
import { KIT_NAME } from '../../core/home.ts';
import { expandHome } from '../../core/paths.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { sessionSettingsFiles } from '../../doctor/settings-env.ts';
import { keepListOf } from '../../permissions/allow-sync.ts';
import type { SettingsFile } from '../../permissions/settings-scope.ts';
import type { HostPaths } from '../../ports/host/index.ts';
import { coreRuleTexts } from '../../rules/pack.ts';
import type { Candidate } from '../../rules/scan.ts';
import { isCleared, RULE_HASH_CLOCK, ruleHashesOf, verdictsByText, VerdictStore } from '../../rules/verdicts.ts';
import { teamSkillsOf } from '../../setup/backup-places.ts';
import { latestBackupOf, listBackups, setupBackupsDir } from '../../setup/backup.ts';
import { scanReport } from '../../setup/scan-report.ts';
import { BYTES_PER_MB } from '../../setup/scan-unused.ts';
import { scanSetup } from '../../setup/scan.ts';
import { claudeSkillDoctor } from '../../setup/skill-doctor.ts';
import { projectsSettingsScope, teamSettingsScope } from '../allow-scope.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { hostIdOf, launcherIfTold, pathsOf, permissionsOf, pluginIfKept, sessionTranscriptsIfKnown, toolCallOf, transcriptsOf } from '../host.ts';
import { setupHostOf } from '../setup-host.ts';
import { teamFolders, teamProjectOf } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamRulesPathsOf } from '../team-rules.ts';
import { setupTeamOf, type SetupTeam } from './setup.ts';

/**
 * `setup scan [--project <dir>] [--days <n>] [--max-mb <n>]`: what the user's Claude Code setup costs every turn in a project, and
 * what to slim (src/setup/scan.ts, its lines src/setup/scan-report.ts). It runs before a team exists too, the first
 * step of the team-setup skill; with a team it reads the team's skills folder, its rules file and those of the teams
 * above it, recorded conflicts and rule verdicts, and runs Claude Code's `/skill-doctor` read only. It only reads.
 */

/** The days of transcripts that tell which skills are in use, unless --days says otherwise. */
export const DEFAULT_SCAN_DAYS = 30;
/**
 * The MB of those transcripts read, newest first, unless --max-mb says otherwise. T1179's review read one busy day,
 * 330.9 MB, in 30 s (~11 MB/s), and its live run found 4.7 GB in 30 days: a whole month takes minutes, where 1 GB
 * keeps a scan near 90 s.
 */
export const DEFAULT_SCAN_MAX_MB = 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A flag that takes a whole number of 1 or more, `fallback` when it is not given. */
function wholeFlagOf(args: ParsedArgs, flag: string, fallback: number): number {
  const text = args.flags.get(flag);
  if (text === undefined) {
    return fallback;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    throw new UsageError(`--${flag} "${text}" is not a whole number of 1 or more`);
  }
  return value;
}

/** The rule lines a stored verdict still clears: none before a team exists. */
async function clearedOf(runtime: CliRuntime, team: SetupTeam | undefined): Promise<(candidate: Candidate) => boolean> {
  if (team === undefined) {
    return () => false;
  }
  const hashes = ruleHashesOf(coreRuleTexts(team.config, KIT_NAME, runtime.platform, RULE_HASH_CLOCK));
  const byText = verdictsByText(await new VerdictStore(runtime.files, team.kit.paths.ruleVerdicts).read());
  return (candidate) => isCleared(candidate, byText, hashes);
}

async function settingsOf(runtime: CliRuntime, team: SetupTeam | undefined, host: HostPaths, project: string): Promise<SettingsFile[]> {
  return team === undefined
    ? projectsSettingsScope(runtime, host, [project])
    : teamSettingsScope(runtime, host, { paths: team.kit.paths, config: team.config, project });
}

export async function scan(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const days = wholeFlagOf(args, 'days', DEFAULT_SCAN_DAYS);
  const maxMb = wholeFlagOf(args, 'max-mb', DEFAULT_SCAN_MAX_MB);
  const flag = args.flags.get('project');
  const asked = flag === undefined ? undefined : resolve(runtime.cwd, expandHome(flag, runtime.userHome));
  const team = await setupTeamOf(runtime, asked);
  const project = asked ?? (team === undefined ? undefined : teamProjectOf(team.config, team.from)) ?? teamFolders(runtime, [])[0] ?? runtime.cwd;
  // The scan's whole work is the host's own files, so a host whose folders teamrig does not know refuses here.
  const host = pathsOf(runtime);
  const claudeDir = host.home(runtime.userHome);
  const secrets = new SecretScanner(team?.config.register.secretPatterns);
  const doctor = claudeSkillDoctor({
    env: runtime.env,
    platform: runtime.platform,
    probe: runtime.probe,
    files: runtime.files,
    node: runtime.self.node,
    hooks: runtime.hooks,
    program: launcherIfTold(runtime)?.program,
  });
  const permissions = permissionsOf(runtime);
  const found = await scanSetup({ files: runtime.files, permissions, plugin: pluginIfKept(runtime), probe: runtime.probe, transcripts: runtime.transcripts, reader: transcriptsOf(runtime), toolCall: toolCallOf(runtime), paths: host, doctor }, {
    paths: host,
    claudeDir,
    userHome: runtime.userHome,
    project,
    skills: team?.kit.paths.skills ?? host.skills(runtime.userHome),
    teamRules: team === undefined ? [] : await teamRulesPathsOf(runtime, team.kit),
    sessions: sessionTranscriptsIfKnown(runtime),
    since: runtime.clock.now() - days * DAY_MS,
    maxBytes: maxMb * BYTES_PER_MB,
    settings: await settingsOf(runtime, team, host, project),
    sessionSettings: sessionSettingsFiles({ paths: host, userHome: runtime.userHome }, project),
    keep: keepListOf(permissions, (team?.config.permissions ?? DEFAULT_PERMISSIONS).keepAllow),
    secrets,
    conflicts: team?.config.ruleConflicts ?? [],
    cleared: await clearedOf(runtime, team),
  });
  const backups = await listBackups({ files: runtime.files, probe: runtime.probe }, setupBackupsDir(runtime.env, runtime.userHome, runtime.platform), setupHostOf(runtime));
  const backup = latestBackupOf(backups, { host: hostIdOf(runtime), hostHome: claudeDir, project, teamSkills: teamSkillsOf(team?.kit.paths.skills, host.skills(runtime.userHome)) });
  const lines = scanReport(found, { project, paths: host, team: team?.name, days, now: runtime.clock.now(), maxMb, userHome: runtime.userHome, secrets, backup });
  lines.forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}
