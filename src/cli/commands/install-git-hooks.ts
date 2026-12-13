import { join } from 'node:path';
import type { KitConfig } from '../../config/types.ts';
import { KIT_NAME, resolveKitHome, type TeamPaths } from '../../core/home.ts';
import { teamPlace } from '../../delivery/places.ts';
import { runLines, withBlock } from '../../git-hooks/hook-block.ts';
import { callsHookLine, hookScriptsDir, missingHookLines, type HookLine } from '../../git-hooks/hook-lines.ts';
import { NEW_SCRIPT_MODE } from '../../git-hooks/hooks-place.ts';
import { installRecordPath, readInstallRecord, withHookBlock, writeInstallRecord } from '../install-record.ts';
import { lookForTeam, openTeamKit, requireConfig } from '../kit.ts';
import { RefusedError, EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { SECRET_HOOKS } from '../secret-hook-check.ts';
import { STAMP_HOOKS } from '../stamp-hook-check.ts';
import type { HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s git hooks step (T7021, security conditions T6953 C2-C4): each repository the team merges into
 * (`delivery.repos`) gets the hook lines `check` asks of it (SECRET-HOOK, and STAMP-HOOK while `commits.stamp` is on)
 * as a marked block in its hook scripts (hook-block.ts), in the common git folder every worktree shares. A line runs
 * the `teamrig` on PATH, never a file of the work tree. A repository whose `core.hooksPath` points git elsewhere, and a
 * script that is not sh, are the person's: the step leaves a PENDING line naming what to add, and writes nothing. Each
 * block is named in the install record before its script is written, so `kit uninstall` takes out only the block; the
 * script keeps its mode, a new one gets 0755. Only a run in a team touches a repository: install usually runs before
 * any team is made. Without `write` nothing is written.
 */
export async function gitHooksStep(runtime: CliRuntime, write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP git hooks');
  const team = await teamOf(runtime);
  if (team.why !== undefined) {
    runtime.out.stdout(`  NOTE ${team.why}: a team's repositories get ${KIT_NAME}'s hook lines from ${KIT_NAME} install in its project`);
    return EXIT.ok;
  }
  const { config, paths } = team;
  const repos = Object.entries(config.delivery.repos);
  if (repos.length === 0) {
    runtime.out.stdout(`  NOTE team ${team.name} names no repository in delivery.repos, so no hook script is changed`);
    return EXIT.ok;
  }
  const hookLines = [...SECRET_HOOKS, ...(config.commits.stamp ? STAMP_HOOKS : [])];
  const outcomes: HostOutcome[] = [];
  for (const [name, repo] of repos) {
    outcomes.push(await repoOutcome(runtime, { name, main: teamPlace(paths, repo.mainCheckout) }, hookLines, write));
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

/** The team the run stands in, its config and folders; or why the step touches no repository. */
type TeamRepos =
  | { readonly name: string; readonly config: KitConfig; readonly paths: Pick<TeamPaths, 'home'>; readonly why?: undefined }
  | { readonly why: string };

async function teamOf(runtime: CliRuntime): Promise<TeamRepos> {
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
          return { why: `team ${found.team}'s repositories are left out (${error.message})` };
        }
        throw error;
      }
  }
}

/** One repository of `delivery.repos`: its name there and the folder of its main checkout. */
interface Repo {
  readonly name: string;
  readonly main: string;
}

/** The hook lines grouped by the script that runs them, in the order git runs the hooks. */
function byHook(hookLines: readonly HookLine[]): ReadonlyMap<string, readonly HookLine[]> {
  const grouped = new Map<string, HookLine[]>();
  hookLines.forEach((hookLine) => grouped.set(hookLine.hook, [...(grouped.get(hookLine.hook) ?? []), hookLine]));
  return grouped;
}

/**
 * How a PENDING line names a line that reads git's stdin in an sh script the person edits: as the lines printed below
 * it, which read the ref lines once, pipe them to the scan and give them back (T7055 F1). The bare line put first would
 * leave the script's own readers (a `while read` check, `git lfs pre-push`) none; put below them, it would scan none.
 */
export const STDIN_PASTE = "as the lines below, right after its #! line, which hand git's ref lines on to the script's own lines";

/**
 * Each hook line named with the script to add it to, as a PENDING line words it; with `paste`, one reading stdin is
 * named as the lines `pastedLines` prints.
 */
function addsOf(hookLines: readonly HookLine[], paste = true): string {
  return hookLines.map((hookLine) => `\`${hookLine.line}\` to ${hookLine.hook}${paste && hookLine.readsStdin === true ? ` ${STDIN_PASTE}` : ''}`).join(', ');
}

/** The lines to paste for each hook line that reads stdin, the same `runLines` writes into a block, indented under PENDING. */
function pastedLines(hookLines: readonly HookLine[]): string[] {
  return hookLines.filter((hookLine) => hookLine.readsStdin === true).flatMap((hookLine) => runLines(hookLine).map((line) => `  + ${line}`));
}

async function repoOutcome(runtime: CliRuntime, repo: Repo, hookLines: readonly HookLine[], write: boolean): Promise<HostOutcome> {
  const { name } = repo;
  const place = runtime.gitHooks.place(repo.main);
  if (place.kind === 'unreadable') {
    return { lines: [`FAILED ${name}: ${repo.main} cannot be read as a git repository (${place.reason}), so its hook scripts were not changed`], failed: true };
  }
  if (place.kind === 'elsewhere') {
    const scripts = hookScriptsDir(place.dir);
    const missing = await missingHookLines(runtime.files, scripts, hookLines);
    return missing.length === 0
      ? { lines: [`UNCHANGED ${name}: its hook scripts in ${scripts} call ${KIT_NAME}'s hook lines already`], failed: false }
      : { lines: [`PENDING ${name}: git runs its hooks from ${scripts} (core.hooksPath), which install leaves to you: add ${addsOf(missing)}`, ...pastedLines(missing)], failed: false };
  }
  const outcome: { lines: string[]; failed: boolean } = { lines: [], failed: false };
  try {
    for (const [hook, lines] of byHook(hookLines)) {
      const scriptOutcome = await scriptLines(runtime, name, join(place.dir, hook), lines, write);
      outcome.lines.push(...scriptOutcome.lines);
      outcome.failed ||= scriptOutcome.failed;
    }
  } catch (error) {
    if (error instanceof RefusedError) {
      return { lines: [...outcome.lines, `FAILED ${name}: ${error.message}`], failed: true };
    }
    throw error;
  }
  return outcome.lines.length === 0 ? { lines: [`UNCHANGED ${name}: its hook scripts in ${place.dir} call ${KIT_NAME}'s hook lines already`], failed: false } : outcome;
}

/** The block for one script: none when it calls every line, else previewed, or written with its mode kept. */
async function scriptLines(runtime: CliRuntime, name: string, file: string, hookLines: readonly HookLine[], write: boolean): Promise<HostOutcome> {
  const text = await runtime.files.read(file);
  if (text !== undefined && (await runtime.gitHooks.isLink(file))) {
    // A write puts a new file in the link's place: the link, and what its target holds later, would be lost (T7055 G3).
    const missing = hookLines.filter((hookLine) => !callsHookLine(text, hookLine));
    return missing.length === 0 ? { lines: [], failed: false } : { lines: [`PENDING ${name}: ${file} is a symbolic link, which install leaves as it is: add ${addsOf(missing)} to the script it points to`, ...pastedLines(missing)], failed: false };
  }
  const added = withBlock(text, hookLines);
  if (added.kind === 'unchanged') {
    return { lines: [], failed: false };
  }
  if (added.kind === 'refused') {
    const missing = hookLines.filter((hookLine) => !callsHookLine(text ?? '', hookLine));
    return { lines: [`PENDING ${name}: ${file} takes no block, as ${added.problem}: add ${addsOf(missing, false)}`], failed: false };
  }
  const steps = added.lines.map((line) => `  + ${line}`);
  if (!write) {
    return { lines: [`PREVIEW nothing written (add --yes to write) ${name}: ${KIT_NAME}'s hook lines join ${file}`, ...steps], failed: false };
  }
  const recordPath = installRecordPath(resolveKitHome(runtime.env, runtime.userHome));
  const record = await readInstallRecord(runtime.files, recordPath);
  // Named before the script is written: a write stopped after it never leaves a block install added that reads as the person's own.
  await writeInstallRecord(runtime.files, recordPath, withHookBlock(record, file, { digest: added.digest, created: added.created, newlineAdded: added.newlineAdded }));
  const mode = text === undefined ? NEW_SCRIPT_MODE : ((await runtime.gitHooks.mode(file)) ?? NEW_SCRIPT_MODE);
  await runtime.files.write(file, added.text);
  if (!(await runtime.gitHooks.setMode(file, mode))) {
    return { lines: [`FAILED ${name}: ${file} holds ${KIT_NAME}'s hook lines, but its mode could not be set back to ${mode.toString(8)}, and git runs no hook script it may not execute`, ...steps], failed: true };
  }
  const made = added.created ? ', a new file' : '';
  return { lines: [`INSTALLED ${name}: ${KIT_NAME}'s hook lines are in ${file}${made}`, ...steps], failed: false };
}
