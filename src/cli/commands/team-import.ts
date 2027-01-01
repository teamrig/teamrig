import { join, relative, resolve, sep } from 'node:path';
import { walkFolder } from '../../core/folder-walk.ts';
import { osErrorText } from '../../core/guards.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { readLauncherRecord } from '../../restore/launcher-refresh.ts';
import type { AccountBudget } from '../../config/types.ts';
import { parseObject } from '../../core/jsonl.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { sha256Of } from '../../setup/backup.ts';
import { detachLines } from '../../setup/team-detach.ts';
import { isUnsupported, type MoveScope } from '../../ports/host/index.ts';
import { BUNDLE_FILE_MAX_BYTES, BUNDLE_MANIFEST, bundleHostFolder, readManifest } from '../../team-move/bundle-format.ts';
import { parseBundleManifest, type BundleManifest } from '../../team-move/bundle-manifest.ts';
import { applyImport } from '../../team-move/import-apply.ts';
import { checkImport, type ImportChecks } from '../../team-move/import-checks.ts';
import { applyHostImport } from '../../team-move/import-host-apply.ts';
import { planHostImport, type HostImportPlan, type HostPlaces } from '../../team-move/import-host-plan.ts';
import { planImport, type BundleEntry, type ImportPlan, type ImportRefusal, type PlannedAboveTeam, type PlannedTeam } from '../../team-move/import-plan.ts';
import { applyUndo, planUndo, type RecordedHostFile, type UndoApplied, type UndoPlan } from '../../team-move/import-undo.ts';
import { IMPORT_RECORD_PATH, STAGING_FOLDER } from '../../team-move/import-places.ts';
import { importWrites, type ImportedBy, type TeamImportWrites } from '../../team-move/import-writes.ts';
import { applyMarkers, markerLines, planMarkers, type MarkerStep } from '../../team-move/import-markers.ts';
import { moveScopeOf, type ScopeTeam } from '../../team-move/move-scope.ts';
import { namedProjects } from '../../team-move/project-names.ts';
import { applyIgnore, ignoreLines, ignoreStep, type IgnoreStep } from '../../setup/pointer-ignore.ts';
import { suppliedKeyPath, type ParentSupply } from '../../team-move/parent-supply.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { TimeZone } from '../../core/zone.ts';
import { hostFolderNamings } from '../host-folder-namings.ts';
import { pairsOf } from '../inputs.ts';
import { readTeamConfig, teamZone, type KitReader } from '../kit.ts';
import { moveCallerOf, type MoveCaller } from '../move-caller.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { configSchemaPathOf } from './config.ts';

/**
 * `team import <dir> [--layout <team>=root|<parent>[,...]] [--map <token>=<path>[,...]] [--drop-keys <team>=<key>[+<key>][,...]]` (T5476 design, section 2;
 * T5950 slice I1): the lead's dry run of a team move's import. It reads the bundle's manifest, checks every entry
 * under the folder against it without following a link, places each team and token on this machine, reads each
 * team config as this teamrig does and plans the detach of each team made root, then prints the plan and everything
 * that stops it. A team hung under a new parent lists the keys of the account's week it sets that the parent would
 * supply, each kept unless `--drop-keys` drops it (T6035). With `--yes --manifest-sha <sha256>` (slice I2) it writes the teams, staged first and moved into
 * place (src/team-move/import-apply.ts); that write is the owner's step, refused where an agent runs it
 * (src/core/settings-writers.ts), and only of the bundle whose manifest the export's printed sha256 pins. The AI CLIs'
 * own files the bundle carries (T6608) are planned below the folders each host's move files port names here and
 * written after the teams (src/team-move/import-host-apply.ts), listed in the first team's record. Each project
 * folder a `--map project:<name>=<dir>` places gets its team pointer last, never over one already there (T6842,
 * src/team-move/import-markers.ts), kept out of git as `team create` keeps it (src/setup/pointer-ignore.ts).
 * `team import --undo <team> [--yes]` (T6036) takes an import back by the record it left in the team's folder
 * (src/team-move/import-undo.ts), the AI CLIs' files too: a dry run first, the owner's `--yes` to remove.
 * An import with no refusal ends with the restore's install as the next step when no logon entry starts it here (T6908).
 */

/** The `--layout` word that makes a team a root team. */
const ROOT_WORD = 'root';

/** The owner's layout: each named team's new parent, or undefined for `root`. */
function layoutOf(text: string | undefined): Map<string, string | undefined> {
  return new Map([...pairsOf('layout', text)].map(([team, parent]) => [team, parent === ROOT_WORD ? undefined : parent]));
}

/** The `+` that joins the keys one team drops in `--drop-keys <team>=<key>+<key>`. */
const KEY_JOIN = '+';

/** The owner's `--drop-keys`: each named team's dotted key names. */
function dropsOf(text: string | undefined): Map<string, string[]> {
  return new Map([...pairsOf('drop-keys', text)].map(([team, keys]) => [team, keys.split(KEY_JOIN).map((key) => key.trim()).filter((key) => key !== '')]));
}

/**
 * The week keys of each team already in this home that the plan hangs a team under, as it reads them here; a team
 * whose config does not load supplies none.
 */
async function budgetsHereOf(runtime: KitReader, plan: ImportPlan): Promise<Map<string, AccountBudget>> {
  const imported = new Set(plan.teams.map((team) => team.name));
  const parents = new Set(plan.teams.flatMap((team) => (team.parent === undefined || imported.has(team.parent) ? [] : [team.parent])));
  const budgets = new Map<string, AccountBudget>();
  for (const parent of parents) {
    const load = await readTeamConfig(runtime, parent);
    if (load.status === 'loaded') {
      budgets.set(parent, load.config.budget);
    }
  }
  return budgets;
}

/** A key's value as the dry run prints it: its JSON. */
function valueText(value: unknown): string {
  return JSON.stringify(value) ?? 'null';
}

function suppliedLines(supply: ParentSupply): string[] {
  return supply.keys.map(
    (key) =>
      `SUPPLIED ${supply.team}: ${suppliedKeyPath(key.key)} ${valueText(key.own)}, which ${supply.parent} would supply as ${valueText(key.parentValue)}: ${key.dropped ? "dropped, so the parent's applies" : 'kept; --drop-keys drops it'}`,
  );
}

/**
 * A bundled file's bytes, or why it cannot be read: gone, too big, or the OS error's code and message (a bundle on a
 * synced folder its provider will not hand over, T6781), so the refusal says what to fix.
 */
async function fileEntryOf(runtime: CliRuntime, path: string, at: string): Promise<BundleEntry> {
  const unread = (why: string): BundleEntry => ({ path: at, kind: 'file', bytes: undefined, unread: why });
  try {
    const size = await runtime.files.size(path);
    if (size === undefined) {
      return unread('it was gone or no regular file when read');
    }
    if (size > BUNDLE_FILE_MAX_BYTES) {
      return unread(`${size} bytes, past the bundle's limit of ${BUNDLE_FILE_MAX_BYTES}`);
    }
    const bytes = await runtime.fileBytes.read(path);
    return bytes === undefined ? unread('it was gone when read') : { path: at, kind: 'file', bytes };
  } catch (error) {
    return unread(osErrorText(error));
  }
}

/** Every entry under the bundle folder but the manifest, at its bundle path with forward slashes. */
async function entriesOf(runtime: CliRuntime, dir: string): Promise<BundleEntry[]> {
  const walked = await walkFolder(runtime.folders, dir, join);
  const pathOf = (path: string): string => relative(dir, path).split(sep).join('/');
  const entries: BundleEntry[] = [];
  for (const path of walked.files.filter((file) => pathOf(file) !== BUNDLE_MANIFEST)) {
    entries.push(await fileEntryOf(runtime, path, pathOf(path)));
  }
  entries.push(...walked.links.map((path): BundleEntry => ({ path: pathOf(path), kind: 'link', bytes: undefined })));
  entries.push(...walked.others.map((path): BundleEntry => ({ path: pathOf(path), kind: 'other', bytes: undefined })));
  return entries;
}

/** The sha256 `--manifest-sha` pins: 64 hex digits, any case. */
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** The owner's pin of the manifest, lower-cased; `--yes` refuses to write without one. */
function pinOf(args: ParsedArgs, writes: boolean): string | undefined {
  const pin = args.flags.get('manifest-sha')?.trim().toLowerCase();
  if (pin !== undefined && !SHA256_PATTERN.test(pin)) {
    throw new UsageError(`--manifest-sha "${pin}" is no sha256: 64 hex digits, as team export printed them`);
  }
  if (writes && pin === undefined) {
    throw new UsageError('--yes needs --manifest-sha <sha256>, the MANIFEST SHA256 line team export printed when it wrote the bundle');
  }
  return pin;
}

/**
 * The bundle's manifest, read and checked, with the sha256 of its bytes; any problem, a pin it does not match
 * included, refuses before the rest of the bundle is read.
 */
async function manifestOf(runtime: CliRuntime, dir: string, pin: string | undefined): Promise<{ manifest: BundleManifest; sha256: string }> {
  const text = await runtime.files.read(join(dir, BUNDLE_MANIFEST));
  if (text === undefined) {
    throw new RefusedError(`${dir} holds no ${BUNDLE_MANIFEST}: it is no teamrig bundle`);
  }
  const sha256 = sha256Of(Buffer.from(text, 'utf8'));
  if (pin !== undefined && pin !== sha256) {
    throw new RefusedError(`${join(dir, BUNDLE_MANIFEST)} has sha256 ${sha256}, not the ${pin} --manifest-sha names: it is not the bundle team export wrote`);
  }
  const read = readManifest(text);
  if (read.kind === 'refused') {
    throw new RefusedError(read.reason);
  }
  const checked = parseBundleManifest(read.format, read.manifest);
  if (!checked.ok) {
    throw new RefusedError(checked.problem);
  }
  return { manifest: checked.value, sha256 };
}

function placeOf(team: PlannedTeam): string {
  const here = team.parent === undefined ? 'root' : `under ${team.parent}`;
  const was = team.bundleParent === undefined ? 'a root' : `under ${team.bundleParent}`;
  return team.parent === team.bundleParent ? here : `${here} (${was} in the bundle)`;
}

/** Each host the bundle carries files of, with the folders its move files port names here, or why it names none. */
function placesOf(runtime: CliRuntime, manifest: BundleManifest, scope: MoveScope): Map<string, HostPlaces> {
  const places = new Map<string, HostPlaces>();
  for (const host of new Set(manifest.hostFiles.map((file) => file.host))) {
    const shipped = runtime.shippedHosts[host];
    if (shipped === undefined) {
      continue;
    }
    const moveFiles = shipped.ports({ env: runtime.env, platform: runtime.platform }).moveFiles;
    places.set(host, isUnsupported(moveFiles) ? { kind: 'none', reason: moveFiles.notice } : { kind: 'folders', folders: moveFiles.folders(scope) });
  }
  return places;
}

/** The imported teams with their configs, each at its folder here, parent first as the checks read them. */
function scopeTeamsOf(plan: ImportPlan, checks: ImportChecks): ScopeTeam[] {
  const folders = new Map(plan.teams.map((team) => [team.name, team.folder]));
  return checks.configs.flatMap(({ team, config }) => {
    const folder = folders.get(team);
    return folder === undefined ? [] : [{ team, folder, config }];
  });
}

/** Each mapped project's pointer step, with the git exclude step of each pointer the import would write. */
interface MarkerPlan {
  readonly steps: readonly MarkerStep[];
  readonly ignores: readonly IgnoreStep[];
}

async function planProjectMarkers(runtime: CliRuntime, plan: ImportPlan, checks: ImportChecks): Promise<MarkerPlan> {
  const teams = scopeTeamsOf(plan, checks);
  const projects = namedProjects(teams.map(({ team, folder, config }) => ({ team, folder, repos: config.delivery.repos })));
  const steps = await planMarkers(runtime.files, plan.tokens, projects);
  const ignores = steps.flatMap((step) => (step.kind === 'write' ? [ignoreStep(runtime.pointerGit, step.path)] : []));
  return { steps, ignores };
}

/**
 * The plan of the AI CLIs' own files (T6608), for the scope of the imported teams as their configs name it here: a
 * target already there refuses, since the import never overwrites a file of an AI CLI.
 */
async function planHosts(runtime: CliRuntime, manifest: BundleManifest, entries: readonly BundleEntry[], plan: ImportPlan, checks: ImportChecks): Promise<HostImportPlan> {
  const scope = moveScopeOf(runtime.userHome, scopeTeamsOf(plan, checks));
  const hosts = planHostImport({
    plan,
    hostFiles: manifest.hostFiles,
    entries,
    platform: runtime.platform,
    namings: hostFolderNamings(runtime),
    projects: scope.projects,
    places: placesOf(runtime, manifest, scope),
  });
  const there: ImportRefusal[] = [];
  for (const file of hosts.files) {
    if ((await runtime.probe.kind(file.target)) !== 'none') {
      there.push({ subject: file.target, reason: `is there already; the import never overwrites a file of ${file.host}` });
    }
  }
  return { files: hosts.files, refusals: [...hosts.refusals, ...there] };
}

/** One line per AI CLI folder the import writes into: where its files land and how many. */
function hostLines(hosts: HostImportPlan): string[] {
  const counts = new Map<string, number>();
  for (const file of hosts.files) {
    const line = `HOST ${bundleHostFolder(file.host, file.kind, file.project)} -> ${file.folder}`;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].map(([line, count]) => `${line}: ${count} file(s)`);
}

/** What the bundle brought of a team above that stayed behind; a team made root here takes it over in its detach. */
function aboveLine({ name, rules, context }: PlannedAboveTeam): string {
  const held = [...(rules === undefined ? [] : ['rules']), ...(context === undefined ? [] : ['kept rules and week keys'])];
  return `ABOVE ${name}: stayed behind; the bundle holds ${held.length === 0 ? 'nothing of it' : `its ${held.join(', ')}`}`;
}

export function importLines(dir: string, manifest: BundleManifest, plan: ImportPlan, checks: ImportChecks, hosts: HostImportPlan, markers: MarkerPlan, writes = false): string[] {
  const bytes = plan.files.reduce((sum, file) => sum + file.size, 0);
  const writer = manifest.writer === undefined ? '' : `, written by teamrig ${manifest.writer}`;
  const highest = plan.highestId === 0 ? 'none' : `T${plan.highestId}`;
  return [
    ...(writes ? [] : ['DRY RUN nothing is written']),
    `BUNDLE ${dir}: format ${manifest.format}${writer}; ${plan.files.length} file(s), ${bytes} byte(s); highest id ${highest}`,
    ...plan.teams.map((team) => `TEAM ${team.name}: ${placeOf(team)}, into ${team.folder}`),
    ...plan.above.map(aboveLine),
    ...plan.tokens.map((token) => `TOKEN ${token.name} = ${token.path} (${token.from})`),
    ...hostLines(hosts),
    ...markerLines(markers.steps),
    ...(writes ? [] : markers.ignores.flatMap((ignore) => ignoreLines(ignore, true))),
    ...checks.configs
      .filter((config) => config.gatedKeys.length > 0)
      .map((config) => `GATED ${config.team}: ${config.gatedKeys.join(', ')}: owner-gated keys, shown for the owner's check`),
    ...checks.detaches.flatMap((detach) => detachLines(detach).map((line) => `DETACH ${line}`)),
    ...checks.supplies.flatMap(suppliedLines),
    ...checks.uncarried.map((mark) => `UNCARRIED ${mark.team} ${mark.task} ${mark.kind}: ${mark.detail}`),
    ...[...plan.refusals, ...checks.refusals, ...hosts.refusals].map((refusal) => `REFUSED ${refusal.subject}: ${refusal.reason}`),
  ];
}

/** The import flags an undo has no use for: it reads the record, never a bundle. */
const BUNDLE_FLAGS = ['layout', 'map', 'manifest-sha'] as const;

export function undoLines(plan: Extract<UndoPlan, { kind: 'planned' }>): string[] {
  const of = (state: string): string[] => [
    ...plan.files.filter((file) => file.state === state).map((file) => file.path),
    ...plan.hostFiles.filter((file) => file.state === state).map((file) => file.target),
  ];
  return [
    `UNDO ${plan.team}: import of ${plan.at}, manifest ${plan.manifestSha256}, in ${plan.folder}`,
    ...of('remove').map((path) => `REMOVE ${path}`),
    ...of('changed').map((path) => `CHANGED ${path}: changed since the import, kept`),
    ...of('gone').map((path) => `GONE ${path}`),
    ...plan.extras.map((path) => `EXTRA ${path}: not written by the import, kept`),
    ...addedTaskLines(plan.addedTasks),
  ];
}

/** Each task the team added since the import, which the kept events file holds; one line when the record cannot tell. */
function addedTaskLines(added: readonly string[] | undefined): string[] {
  if (added === undefined) {
    return ['ADDED unknown: the import record lists no tasks, so the tasks added since the import cannot be told apart'];
  }
  return added.map((id) => `ADDED ${id}: added since the import, kept in the changed events file`);
}

export function undoneLines(team: string, applied: UndoApplied): string[] {
  const folder = applied.folderRemoved
    ? `UNDONE ${team}: its folder is gone`
    : `UNDONE ${team}: ${applied.kept.length} kept, so the folder and its import record stay; run the undo again once they are dealt with`;
  return [...applied.removed.map((path) => `REMOVED ${path}`), ...applied.kept.map((path) => `KEPT ${path}`), folder];
}

/**
 * The folder a recorded AI CLI file sits below, as the host's move files port names it again here: for the person,
 * the file's project at the folder the import found it in, and the skill name its path starts with. The record is
 * a file a session could write, so it names only which of the port's folders, never a folder itself.
 */
function hostFolderOf(runtime: CliRuntime, file: RecordedHostFile): string | undefined {
  const shipped = runtime.shippedHosts[file.host];
  const moveFiles = shipped?.ports({ env: runtime.env, platform: runtime.platform }).moveFiles;
  if (moveFiles === undefined || isUnsupported(moveFiles)) {
    return undefined;
  }
  const projects = new Map(file.project === undefined || file.projectFolder === undefined ? [] : [[file.project, file.projectFolder]]);
  const skillPrefixes = [file.path.split('/')[0] ?? ''];
  return moveFiles.folders({ userHome: runtime.userHome, projects, skillPrefixes }).find((place) => place.kind === file.kind && place.project === file.project)?.folder;
}

async function undoImport(args: ParsedArgs, runtime: CliRuntime, team: string): Promise<ExitCode> {
  if (args.positionals.length > 0) {
    throw new UsageError(`--undo reads the team's import record, so it takes no <dir>: unexpected "${args.positionals[0]}"`);
  }
  const bundleFlag = BUNDLE_FLAGS.find((flag) => args.flags.has(flag));
  if (bundleFlag !== undefined) {
    throw new UsageError(`--undo reads no bundle, so --${bundleFlag} has no use with it`);
  }
  await moveCallerOf(args, runtime, 'undoes a team import');
  const writes = args.switches.has(WRITE_SWITCH);
  const home = resolveKitHome(runtime.env, runtime.userHome);
  const plan = await planUndo({ files: runtime.files, bytes: runtime.fileBytes, home, teamsFolder: teamsFolderOf(runtime), team, hostFolderOf: (file) => hostFolderOf(runtime, file) });
  if (plan.kind === 'refused') {
    throw new RefusedError(`the undo stops: ${plan.reason}`);
  }
  [...(writes ? [] : ['DRY RUN nothing is removed']), ...undoLines(plan)].forEach((line) => runtime.out.stdout(line));
  if (writes) {
    undoneLines(team, await applyUndo(runtime.files, runtime.fileBytes, home, plan)).forEach((line) => runtime.out.stdout(line));
  }
  return EXIT.ok;
}

export async function teamImport(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const undo = args.flags.get('undo');
  if (undo !== undefined) {
    return undoImport(args, runtime, undo.trim());
  }
  const dir = resolve(runtime.cwd, onePositional(args, 'dir'));
  const caller = await moveCallerOf(args, runtime, 'imports a team');
  const layout = layoutOf(args.flags.get('layout'));
  const map = pairsOf('map', args.flags.get('map'));
  const writes = args.switches.has(WRITE_SWITCH);
  const pin = pinOf(args, writes);
  const schema = parseObject((await runtime.files.read(configSchemaPathOf(runtime.self.script))) ?? '');
  if (schema === undefined) {
    throw new RefusedError(`no config schema at ${configSchemaPathOf(runtime.self.script)}; reinstall teamrig`);
  }
  const { manifest, sha256 } = await manifestOf(runtime, dir, pin);
  const teamsFolder = teamsFolderOf(runtime);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const entries = await entriesOf(runtime, dir);
  const plan = planImport({
    manifest,
    entries,
    teamsHere: await runtime.files.list(teamsFolder),
    kitHome,
    userHome: runtime.userHome,
    platform: runtime.platform,
    namings: hostFolderNamings(runtime),
    folderOf: (team) => join(teamsFolder, team),
    layout,
    map,
  });
  const now = new Date(runtime.clock.now());
  // A fresh machine has no team to take a zone from (T6716): the person's own run reads the day in the machine's.
  const day = (caller.kind === 'lead' ? teamZone(caller.config, runtime) : TimeZone.resolve(undefined, runtime.timeZone)).day(now);
  const checks = await checkImport({ plan, schema, day, budgetsHere: await budgetsHereOf(runtime, plan), drops: dropsOf(args.flags.get('drop-keys')) });
  const hosts = await planHosts(runtime, manifest, entries, plan, checks);
  const markers = await planProjectMarkers(runtime, plan, checks);
  importLines(dir, manifest, plan, checks, hosts, markers, writes).forEach((line) => runtime.out.stdout(line));
  const refused = plan.refusals.length + checks.refusals.length + hosts.refusals.length;
  if (refused > 0) {
    throw new RefusedError(`the import stops: ${refused} refusal(s); nothing was written`);
  }
  if (writes) {
    const writesOfTeams = importWrites({ plan, checks, hostFiles: hosts.files, manifestSha256: sha256, at: now.toISOString(), by: importedByOf(caller) });
    await writeTeams(runtime, kitHome, join(kitHome, STAGING_FOLDER, stampOf(now)), plan, writesOfTeams);
    await writeHosts(runtime, plan, hosts);
    await writeMarkers(runtime, markers);
  }
  if (await restoreMissing(runtime)) {
    runtime.out.stdout(RESTORE_NEXT_LINE);
  }
  return EXIT.ok;
}

/** Writes the mapped projects' pointers once the teams and the AI CLIs' files are in, each written one kept out of git. */
async function writeMarkers(runtime: CliRuntime, markers: MarkerPlan): Promise<void> {
  const applied = await applyMarkers(runtime.files, markers.steps);
  markerLines(applied, true).forEach((line) => runtime.out.stdout(line));
  const written = new Set(applied.flatMap((step) => (step.kind === 'write' ? [step.path] : [])));
  for (const ignore of markers.ignores.filter((step) => step.kind !== 'none' && written.has(step.pointer))) {
    await applyIgnore(runtime.files, ignore);
    ignoreLines(ignore, false).forEach((line) => runtime.out.stdout(line));
  }
}

/** What an import says on a machine whose restore no logon entry starts, as a fresh one the team moves to (T6908). */
export const RESTORE_NEXT_LINE = `NEXT on this machine: ${KIT_NAME} restore install --yes, so a restart brings the sessions back`;

/**
 * Whether the system has a logon entry for the restore and it is not there, read live, while nobody ran `restore
 * uninstall` here (the launcher record's mark): the same reading as check's RESTORE-MISSING and doctor's restore-missing.
 */
async function restoreMissing(runtime: CliRuntime): Promise<boolean> {
  const { logon } = runtime.restore;
  if (logon === undefined || (await logon.read()) !== undefined) {
    return false;
  }
  const record = await readLauncherRecord(runtime.files, resolveKitHome(runtime.env, runtime.userHome));
  return record?.uninstalled !== true;
}

/** Who the import's records name as running it: the lead's session, or the owner for the person's own run. */
function importedByOf(caller: MoveCaller): ImportedBy {
  return caller.kind === 'lead' ? { kind: 'session', id: caller.id } : { kind: 'owner' };
}

/** A run's staging folder name: its start, with no character a file name refuses on any system. */
function stampOf(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

async function writeTeams(runtime: CliRuntime, home: string, staging: string, plan: ImportPlan, writes: readonly TeamImportWrites[]): Promise<void> {
  if ((await runtime.files.list(staging)).length > 0) {
    throw new RefusedError(`${staging} holds files already: another import runs, or one stopped there; nothing was written`);
  }
  const targets = plan.teams.map((team) => ({ team: team.name, folder: team.folder }));
  const applied = await applyImport({ files: runtime.files, bytes: runtime.fileBytes, home, staging, targets, writes });
  if (applied.kind === 'stopped') {
    throw new RefusedError(`the import stopped: ${applied.reason}`);
  }
  for (const written of writes) {
    runtime.out.stdout(`WROTE ${written.team}: ${written.files.length} file(s) and ${IMPORT_RECORD_PATH}`);
  }
}

/**
 * Writes the AI CLIs' own files once the teams are in place. A stop leaves the files written so far, which the first
 * team's import record already lists, so its undo takes them back with the teams.
 */
async function writeHosts(runtime: CliRuntime, plan: ImportPlan, hosts: HostImportPlan): Promise<void> {
  const applied = await applyHostImport(runtime.files, hosts.files);
  hostLines({ files: applied.kind === 'written' ? applied.files : applied.written, refusals: [] }).forEach((line) => runtime.out.stdout(`WROTE ${line}`));
  if (applied.kind === 'stopped') {
    const first = plan.teams[0]?.name ?? '<team>';
    throw new RefusedError(`the import stopped writing the AI CLIs' files: ${applied.reason}; team import --undo ${first} takes back what was written`);
  }
}
