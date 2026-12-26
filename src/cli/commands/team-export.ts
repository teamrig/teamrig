import { join, resolve } from 'node:path';
import { ACCOUNT_BUDGET_KEYS, type KitConfig } from '../../config/types.ts';
import { osErrorText } from '../../core/guards.ts';
import type { TeamPaths } from '../../core/home.ts';
import { resolveKitHome } from '../../core/home.ts';
import { walkFolder } from '../../core/folder-walk.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { fileSecretFindersOf } from '../../secret-guard/finders.ts';
import { deliveryDirOf } from '../../delivery/places.ts';
import { taskNumber } from '../../register/fold.ts';
import { BUNDLE_FILE_MAX_BYTES } from '../../team-move/bundle-format.ts';
import { bundleWrites, type BundleWrites } from '../../team-move/bundle-write.ts';
import {
  isCarried,
  planExport,
  type ExportAbove,
  type ExportFile,
  type ExportHostFolder,
  type ExportPlan,
  type ExportTeam,
  type LoosePath,
  type PlannedAbove,
  type ReviewedFile,
} from '../../team-move/export-plan.ts';
import { isUnsupported, type MoveScope } from '../../ports/host/index.ts';
import { teamInventory } from '../../team-move/inventory.ts';
import { textOfBytes } from '../../team-move/file-text.ts';
import { moveScopeOf } from '../../team-move/move-scope.ts';
import type { PathRoot } from '../../team-move/path-tokens.ts';
import { onePositional, requiredFlag, type ParsedArgs } from '../args.ts';
import { hostFolderNamings } from '../host-folder-namings.ts';
import { listOf } from '../inputs.ts';
import { moveCallerOf, type MoveCaller } from '../move-caller.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamRegister } from '../team-register.ts';
import { loadTree, type KitTree, type TreeTeam } from '../tree.ts';

/**
 * `team export <team[,team]> [--subtree] --out <dir> [--include-private] [--skip <paths>] [--skip-file <file>]
 * [--reviewed <file>@<sha256>,...] [--yes]` (T5476 design, T5950 slice E2): the lead's dry run of a team move's bundle. It
 * walks each team's folder without following a link, sides every file by the team's inventory, rewrites machine paths to
 * tokens and scans the rewritten bytes for secrets, then prints what the bundle would hold and what stops it. The AI CLIs
 * the teams run on add their own files a move carries (T6608: each project's memory, the teams' own skills) through the
 * same steps. A file the owner read and found holding no secret though a shape matches goes in when `--reviewed` pins it
 * to the sha256 of its bytes (T6652). A team above an exported one that is not exported stays on this machine, and its
 * rules, kept rules and account week keys go in beside the teams, so an import can make the exported team a root that
 * still follows them (T5979). With `--yes` (slice E3) it writes the bundle and prints the
 * manifest's sha256; that write is the owner's step, refused where an agent runs it (src/core/settings-writers.ts).
 */

/** A team chosen for the export, with its loaded kit and config. */
interface ChosenTeam {
  readonly name: string;
  readonly found: TreeTeam;
}

/** The teams an export may name, and how a refusal words them. */
interface Reach {
  readonly teams: ReadonlySet<string>;
  readonly text: string;
}

/**
 * The teams the caller may export: the lead's own team and those below it; for the person's own run (T6716), the
 * team `--team` names and those below it, else every team here, as the owner moves the teams of the whole machine.
 */
function reachOf(caller: MoveCaller, team: string | undefined, loaded: KitTree): Reach {
  const own = caller.kind === 'lead' ? caller.kit.paths.team : team;
  if (own === undefined) {
    return { teams: new Set(loaded.teams.keys()), text: 'a team here' };
  }
  if (caller.kind === 'person' && !loaded.teams.has(own)) {
    throw new RefusedError(`--team ${own} names no team here with a config that loads`);
  }
  return { teams: new Set(loaded.tree.walk(own).map((step) => step.team)), text: `${own} or a team below it` };
}

/**
 * The teams to export: those named, and with --subtree every team below each, in walk order, each once. The tree holds
 * only teams whose config loaded, so each team it walks is in `loaded.teams`.
 */
function chosenTeams(names: readonly string[], subtree: boolean, loaded: KitTree, reach: Reach): ChosenTeam[] {
  const chosen: ChosenTeam[] = [];
  for (const name of names) {
    if (!reach.teams.has(name)) {
      throw new RefusedError(`team ${name} is not ${reach.text} with a config that loads`);
    }
    const teams = subtree ? loaded.tree.walk(name).map((step) => step.team) : [name];
    for (const team of teams.filter((team) => !chosen.some((held) => held.name === team))) {
      const found = loaded.teams.get(team);
      chosen.push(...(found === undefined ? [] : [{ name: team, found }]));
    }
  }
  return chosen;
}

/** The teams above the chosen ones that stay behind, a chain's root first, each once. */
function teamsAbove(chosen: readonly ChosenTeam[], loaded: KitTree): ChosenTeam[] {
  const taken = new Set(chosen.map(({ name }) => name));
  const names = [...new Set(chosen.flatMap(({ name }) => loaded.tree.ancestorsOf(name)))].filter((name) => !taken.has(name));
  return names.flatMap((name) => {
    const found = loaded.teams.get(name);
    return found === undefined ? [] : [{ name, found }];
  });
}

/**
 * What the exported teams follow from a team above that stays behind: its rules file, when it has one, and from its
 * config the kept rules and the account's week keys as it reads them, its own or those of the team above it.
 */
async function readAbove(runtime: CliRuntime, { name, found }: ChosenTeam, loaded: KitTree): Promise<ExportAbove> {
  const { teamRules, config } = found.kit.paths;
  const hasRules = (await runtime.probe.kind(teamRules)) !== 'none';
  const { budget, ruleConflicts } = found.config;
  return {
    name,
    parent: loaded.tree.parentOf(name),
    rules: hasRules ? await fileOf(runtime, teamRules) : undefined,
    config: await fileOf(runtime, config),
    context: { ruleConflicts, budget: Object.fromEntries(ACCOUNT_BUDGET_KEYS.map((key) => [key, budget[key]])) },
  };
}

/**
 * A line for each team, exported or above one, whose parent has no config that loads: the tree does not hold that
 * parent, so nothing of it, or of a team above it, can go in.
 */
function unreadAboveLines(teams: readonly ChosenTeam[], loaded: KitTree): string[] {
  return teams.flatMap(({ name }) => {
    const parent = loaded.tree.node(name)?.parent;
    return parent === undefined || loaded.tree.parentOf(name) !== undefined
      ? []
      : [`ABOVE ${parent}: the team above ${name} has no config that loads, so its rules and week keys stay behind`];
  });
}

/** The named roots a path may be tokenized to: the kit home, the user's home, each team's folder, each project folder. */
function rootsOf(runtime: CliRuntime, loaded: KitTree, projects: ReadonlyMap<string, string>): PathRoot[] {
  const roots: PathRoot[] = [
    { name: 'kitHome', path: resolveKitHome(runtime.env, runtime.userHome) },
    { name: 'userHome', path: runtime.userHome },
  ];
  for (const [team, { kit }] of loaded.teams) {
    roots.push({ name: `team:${team}`, path: kit.paths.home });
  }
  for (const [name, path] of projects) {
    roots.push({ name: `project:${name}`, path });
  }
  return roots;
}

/** The AI CLIs' folders the move carries, their links, and a line for each host that carries none. */
interface HostRead {
  readonly folders: readonly ExportHostFolder[];
  readonly links: readonly string[];
  readonly notices: readonly string[];
}

/**
 * Reads the own files of each AI CLI the chosen teams run on (T6608): the host's move files port names its folders
 * for this machine's scope, and each is walked without following a link and kept to the names the port gives. A
 * host that ships no such port, or that this teamrig does not ship, carries nothing and says so.
 */
async function readHosts(runtime: CliRuntime, chosen: readonly ChosenTeam[], scope: MoveScope): Promise<HostRead> {
  const folders: ExportHostFolder[] = [];
  const links: string[] = [];
  const notices: string[] = [];
  for (const host of [...new Set(chosen.flatMap(({ found }) => found.config.hosts))]) {
    const shipped = runtime.shippedHosts[host];
    const moveFiles = shipped === undefined ? undefined : shipped.ports({ env: runtime.env, platform: runtime.platform }).moveFiles;
    if (moveFiles === undefined || isUnsupported(moveFiles)) {
      const why = moveFiles === undefined ? 'not a host this teamrig ships' : moveFiles.notice;
      notices.push(`HOST ${host}: ${why}; its own files stay on this machine`);
      continue;
    }
    for (const { kind, project, folder, namePrefixes } of moveFiles.folders(scope)) {
      const walked = await walkFolder(runtime.folders, folder, join);
      const carried = (path: string): boolean => isCarried(folder, path, namePrefixes);
      const files: ExportFile[] = [];
      for (const path of walked.files.filter(carried)) {
        files.push(await fileOf(runtime, path));
      }
      files.push(...walked.others.filter(carried).map(notAFileOf));
      links.push(...walked.links.filter(carried));
      folders.push({ host, kind, project, folder, files });
    }
  }
  return { folders, links, notices };
}

/**
 * A file as the plan takes it: its UTF-8 text, its bytes when it is no text, or no text at all when unreadable or too
 * big, with why: the OS error's code and message (a synced folder's file its provider will not hand over, T6781), so
 * the refusal says what to fix.
 */
async function fileOf(runtime: CliRuntime, path: string): Promise<ExportFile> {
  let size: number | undefined;
  let bytes: Uint8Array | undefined;
  try {
    size = await runtime.files.size(path);
    if (size === undefined) {
      return { path, text: undefined, unread: 'it was gone or no regular file when read' };
    }
    if (size > BUNDLE_FILE_MAX_BYTES) {
      return { path, text: undefined, unread: `${size} bytes, past the bundle's limit of ${BUNDLE_FILE_MAX_BYTES}` };
    }
    bytes = await runtime.fileBytes.read(path);
  } catch (error) {
    return { path, text: undefined, unread: osErrorText(error) };
  }
  if (bytes === undefined) {
    return { path, text: undefined, unread: 'it was gone when read' };
  }
  const text = textOfBytes(bytes);
  return text === undefined ? { path, bytes } : { path, text };
}

/** An entry that is no regular file, folder or link (a device, a pipe): nothing a bundle can carry. */
function notAFileOf(path: string): ExportFile {
  return { path, text: undefined, unread: 'it is no regular file, folder or link' };
}

interface TeamRead {
  readonly team: ExportTeam;
  readonly links: readonly string[];
  readonly highestId: number;
}

async function readTeam(runtime: CliRuntime, name: string, paths: TeamPaths, config: KitConfig, parent: string | undefined): Promise<TeamRead> {
  const walked = await walkFolder(runtime.folders, paths.home, join);
  const files: ExportFile[] = [];
  for (const path of walked.files) {
    files.push(await fileOf(runtime, path));
  }
  files.push(...walked.others.map(notAFileOf));
  const inventory = teamInventory(paths, { deliveryDir: deliveryDirOf(config.delivery, paths) });
  const snapshot = await teamRegister(runtime, paths, config).snapshot();
  return { team: { name, parent, folder: paths.home, inventory, files }, links: walked.links, highestId: taskNumber(snapshot.state.nextId) - 1 };
}

/** What of a team above goes in, by file, so the lead sees which team's words leave this machine. */
function aboveLine(team: PlannedAbove): string {
  const files = team.files.length === 0 ? 'nothing' : team.files.map((file) => file.path).join(', ');
  return `ABOVE ${team.name}: ${files} in; the team itself stays on this machine`;
}

function planLines(plan: ExportPlan, out: string, reads: readonly TeamRead[], hosts: HostRead, unreadAbove: readonly string[], highestId: number, writes: boolean): string[] {
  const all = [...plan.files, ...plan.hostFiles, ...plan.above.flatMap((team) => team.files)];
  const tokens = [...new Set(all.flatMap((file) => [...file.tokens.keys()]))].sort();
  const bytes = all.reduce((sum, file) => sum + file.size, 0);
  // Only a team's file can be binary: an AI CLI's or a team above's goes in as text or is refused (export-plan.ts).
  const binary = plan.files.filter((file) => file.text === undefined).length;
  const tree = reads.map(({ team }) => (team.parent === undefined ? `${team.name} (root)` : `${team.name} under ${team.parent}`));
  return [
    ...(writes ? [] : ['DRY RUN nothing is written']),
    `BUNDLE ${out}: ${all.length} file(s)${binary === 0 ? '' : ` (${binary} binary, carried byte for byte)`}, ${bytes} byte(s); teams ${tree.join(', ')}`,
    ...reads.map(({ team }) => {
      const kept = plan.files.filter((file) => file.team === team.name).length;
      const left = plan.leftOut.get(team.name);
      const counts = left === undefined ? '' : `; left out: machine ${left.machine}, private ${left.private}, unknown ${left.unknown}, skipped ${left.skipped}`;
      return `TEAM ${team.name}: ${kept} file(s) in${counts}`;
    }),
    ...plan.hostFolders.map((folder) => `HOST ${folder.place}: ${folder.files} file(s) in; left out: skipped ${folder.skipped}`),
    ...hosts.notices,
    ...plan.above.map(aboveLine),
    ...unreadAbove,
    ...[...reads.flatMap(({ links }) => links), ...hosts.links].map((link) => `LINK ${link}: a link, never followed or copied`),
    `TOKENS ${tokens.length === 0 ? 'none' : tokens.join(', ')}`,
    `HIGHEST ID ${highestId === 0 ? 'none' : `T${highestId}`}`,
    'NOTE e-mail addresses, git authors and names in notes go in as written',
    ...looseLines(plan.loosePaths),
    ...plan.skipped.map((file) => `SKIPPED ${file.team}/${file.path}: named in --skip`),
    ...plan.unknown.map((file) => `UNKNOWN ${file.team}/${file.path}: no file teamrig knows, left out; copy it by hand if the new machine needs it`),
    ...plan.reviewed.map(
      (file) =>
        `REVIEWED ${file.team}/${file.path}: a secret shape (${file.description})${file.line === undefined ? '' : ` on line ${file.line}`}, carried as reviewed at sha256 ${file.sha256}`,
    ),
    ...plan.refusals.map((refusal) => `REFUSED ${refusal.team}/${refusal.path}: ${refusal.reason}`),
  ];
}

/**
 * One line per file holding paths under no root, naming the first, then the total: a team's notes and logs hold
 * thousands (other projects, worktrees, test fixtures), each carried as written, so a line per path would bury the
 * refusals that do stop the export.
 */
function looseLines(loosePaths: readonly LoosePath[]): string[] {
  const byFile = new Map<string, { first: LoosePath; count: number }>();
  for (const loose of loosePaths) {
    const key = `${loose.team}/${loose.file}`;
    const held = byFile.get(key);
    byFile.set(key, held === undefined ? { first: loose, count: 1 } : { first: held.first, count: held.count + 1 });
  }
  if (byFile.size === 0) {
    return [];
  }
  return [
    ...[...byFile].map(([file, { first, count }]) => `UNRESOLVED ${file}: ${count} path(s) under no root, first on line ${first.line}: ${first.path}`),
    `UNRESOLVED total ${loosePaths.length} path(s) under no root in ${byFile.size} file(s), each carried as written`,
  ];
}

/**
 * The paths a `--skip-file` lists (T6653): one per line, blank lines and `#` comments left out, so the lead keeps the
 * list judged at the dry run days before move day, each with its reason, and runs the move with the same list. A
 * file that cannot be read stops the export: a list silently taken as empty would carry what it was written to leave out.
 */
async function skipFileLines(runtime: CliRuntime, flag: string | undefined): Promise<string[]> {
  if (flag === undefined) {
    return [];
  }
  const path = resolve(runtime.cwd, flag);
  let text: string | undefined;
  try {
    text = await runtime.files.read(path);
  } catch (error) {
    throw new RefusedError(`--skip-file ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (text === undefined) {
    throw new RefusedError(`--skip-file ${path} is not there; check the path`);
  }
  // A `#` opening a line, or after a space or tab, starts the reason; one inside a name such as `c#.md` stays in it.
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
    .filter((line) => line !== '');
}

const SHA256 = /^[0-9a-f]{64}$/i;

/**
 * One `--reviewed <file>@<sha256>` entry: split at the last `@`, since a path may hold one and a sha256 never does;
 * the path resolved from the working folder, the sha256 lowercased as the plan writes it.
 */
function reviewedFileOf(entry: string, cwd: string): ReviewedFile {
  const at = entry.lastIndexOf('@');
  const path = at === -1 ? '' : entry.slice(0, at);
  const sha256 = at === -1 ? '' : entry.slice(at + 1);
  if (path === '' || !SHA256.test(sha256)) {
    throw new RefusedError(`--reviewed ${entry} is not <file>@<sha256>: the file you read, then the 64 hex digits of its bytes' sha256 the refusal names`);
  }
  return { path: resolve(cwd, path), sha256: sha256.toLowerCase() };
}

export async function teamExport(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const names = listOf('<team>', onePositional(args, 'team'));
  const caller = await moveCallerOf(args, runtime, 'exports a team');
  const out = resolve(runtime.cwd, requiredFlag(args.flags, 'out'));
  if ((await runtime.probe.kind(out)) === 'file' || (await runtime.files.list(out)).length > 0) {
    throw new RefusedError(`--out ${out} is not an empty folder; a bundle goes in a new one`);
  }
  const skipFlag = args.flags.get('skip');
  const skip = [
    ...(skipFlag === undefined ? [] : listOf('--skip', skipFlag)),
    ...(await skipFileLines(runtime, args.flags.get('skip-file'))),
  ].map((path) => resolve(runtime.cwd, path));
  const reviewedFlag = args.flags.get('reviewed');
  const reviewed = reviewedFlag === undefined ? [] : listOf('--reviewed', reviewedFlag).map((entry) => reviewedFileOf(entry, runtime.cwd));
  const loaded = await loadTree(runtime);
  const chosen = chosenTeams(names, args.switches.has('subtree'), loaded, reachOf(caller, args.flags.get('team'), loaded));
  const reads: TeamRead[] = [];
  const patterns = new Set<string>();
  const envNames = new Set<string>();
  const staying = teamsAbove(chosen, loaded);
  for (const { found } of [...chosen, ...staying]) {
    found.config.register.secretPatterns.forEach((pattern) => patterns.add(pattern));
    found.config.secretGuard.envNames.forEach((envName) => envNames.add(envName));
  }
  for (const { name, found } of chosen) {
    reads.push(await readTeam(runtime, name, found.kit.paths, found.config, loaded.tree.parentOf(name)));
  }
  const above: ExportAbove[] = [];
  for (const team of staying) {
    above.push(await readAbove(runtime, team, loaded));
  }
  const highestId = Math.max(0, ...reads.map((read) => read.highestId));
  const scope = moveScopeOf(
    runtime.userHome,
    chosen.map(({ name, found }) => ({ team: name, folder: found.kit.paths.home, config: found.config })),
  );
  const hosts = await readHosts(runtime, chosen, scope);
  const plan = planExport({
    teams: reads.map((read) => read.team),
    hostFolders: hosts.folders,
    above,
    roots: rootsOf(runtime, loaded, scope.projects),
    platform: runtime.platform,
    namings: hostFolderNamings(runtime),
    includePrivate: args.switches.has('include-private'),
    skip,
    reviewed,
    finders: fileSecretFindersOf([...patterns], [...envNames]),
    highestId,
  });
  const writes = args.switches.has(WRITE_SWITCH);
  planLines(plan, out, reads, hosts, unreadAboveLines([...chosen, ...staying], loaded), highestId, writes).forEach((line) => runtime.out.stdout(line));
  if (plan.unusedSkips.length > 0) {
    throw new RefusedError(`--skip or --skip-file names no file of the teams exported: ${plan.unusedSkips.join(', ')}; check the path`);
  }
  if (plan.unusedReviews.length > 0) {
    throw new RefusedError(`--reviewed names no file of the teams exported that a secret shape matches: ${plan.unusedReviews.join(', ')}; check the path`);
  }
  if (plan.refusals.length > 0) {
    throw new RefusedError(`the export stops: ${plan.refusals.length} file(s) refused`);
  }
  if (writes) {
    await writeBundle(runtime, out, bundleWrites(plan));
  }
  return EXIT.ok;
}

/** The writes' bundle path as a path under `out` on this machine. */
function placed(out: string, path: string): string {
  return join(out, ...path.split('/'));
}

/**
 * Writes each file, then the manifest last, every one only where none is yet: a file another writer put in `out`
 * after the empty-folder check stops the export instead of being overwritten or carried as this export's, and a
 * folder a crash or a second run left without `bundle.json` holds no bundle an import would read. Prints the
 * manifest's sha256 for the import's pin.
 */
async function writeBundle(runtime: CliRuntime, out: string, writes: BundleWrites): Promise<void> {
  for (const file of writes.files) {
    await createOrRefuse(runtime, placed(out, file.path), file.bytes, out);
  }
  await createOrRefuse(runtime, placed(out, writes.manifest.path), writes.manifest.bytes, out);
  runtime.out.stdout(`WROTE ${out}: ${writes.files.length} file(s) and ${writes.manifest.path}`);
  runtime.out.stdout(`MANIFEST SHA256 ${writes.manifest.sha256}`);
  runtime.out.stdout(`NEXT on the new machine, after its dry run: teamrig team import <dir> --yes --manifest-sha ${writes.manifest.sha256}`);
}

async function createOrRefuse(runtime: CliRuntime, path: string, bytes: Uint8Array, out: string): Promise<void> {
  if (!(await runtime.fileBytes.createExclusive(path, bytes))) {
    throw new RefusedError(`${path} appeared while the export wrote; the bundle in ${out} is not this export's, so export again into a new folder`);
  }
}
