import { join, relative, resolve, sep } from 'node:path';
import { walkFolder } from '../../core/folder-walk.ts';
import { resolveKitHome } from '../../core/home.ts';
import { parseObject } from '../../core/jsonl.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { sha256Of } from '../../setup/backup.ts';
import { detachLines } from '../../setup/team-detach.ts';
import { BUNDLE_MANIFEST, readManifest } from '../../team-move/bundle-format.ts';
import { parseBundleManifest, type BundleManifest } from '../../team-move/bundle-manifest.ts';
import { applyImport } from '../../team-move/import-apply.ts';
import { checkImport, type ImportChecks } from '../../team-move/import-checks.ts';
import { planImport, type BundleEntry, type ImportPlan, type PlannedTeam } from '../../team-move/import-plan.ts';
import { IMPORT_RECORD_PATH, importWrites, type TeamImportWrites } from '../../team-move/import-writes.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, listOf } from '../inputs.ts';
import { leadOnly, openTeamKit, requireConfig, rosterOf, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { configSchemaPathOf } from './config.ts';

/**
 * `team import <dir> [--layout <team>=root|<parent>[,...]] [--map <token>=<path>[,...]]` (T5476 design, section 2;
 * T5950 slice I1): the lead's dry run of a team move's import. It reads the bundle's manifest, checks every entry
 * under the folder against it without following a link, places each team and token on this machine, reads each
 * team config as this teamrig does and plans the detach of each team made root, then prints the plan and everything
 * that stops it. With `--yes --manifest-sha <sha256>` (slice I2) it writes the teams, staged first and moved into
 * place (src/team-move/import-apply.ts); that write is the owner's step, refused where an agent runs it
 * (src/core/settings-writers.ts), and only of the bundle whose manifest the export's printed sha256 pins.
 */

/** A bundled file bigger than this is not read: the plan counts it as unreadable, which refuses the import. */
export const IMPORT_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** The `--layout` word that makes a team a root team. */
const ROOT_WORD = 'root';

/** `<key>=<value>` pairs of a comma list flag, each key once; the value may hold `=` (a path), never a comma. */
function pairsOf(flag: string, text: string | undefined): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const item of text === undefined ? [] : listOf(`--${flag}`, text)) {
    const at = item.indexOf('=');
    const key = at < 0 ? '' : item.slice(0, at).trim();
    const value = at < 0 ? '' : item.slice(at + 1).trim();
    if (key === '' || value === '') {
      throw new UsageError(`--${flag} "${item}" is no <name>=<value>`);
    }
    if (pairs.has(key)) {
      throw new UsageError(`--${flag} names ${key} twice`);
    }
    pairs.set(key, value);
  }
  return pairs;
}

/** The owner's layout: each named team's new parent, or undefined for `root`. */
function layoutOf(text: string | undefined): Map<string, string | undefined> {
  return new Map([...pairsOf('layout', text)].map(([team, parent]) => [team, parent === ROOT_WORD ? undefined : parent]));
}

/** A bundled file's text, or undefined when it cannot be read as text: unreadable or too big. */
async function textOf(runtime: CliRuntime, path: string): Promise<string | undefined> {
  const size = await runtime.files.size(path);
  if (size === undefined || size > IMPORT_FILE_MAX_BYTES) {
    return undefined;
  }
  try {
    return await runtime.files.read(path);
  } catch {
    return undefined;
  }
}

/** Every entry under the bundle folder but the manifest, at its bundle path with forward slashes. */
async function entriesOf(runtime: CliRuntime, dir: string): Promise<BundleEntry[]> {
  const walked = await walkFolder(runtime.folders, dir, join);
  const pathOf = (path: string): string => relative(dir, path).split(sep).join('/');
  const entries: BundleEntry[] = [];
  for (const path of walked.files.filter((file) => pathOf(file) !== BUNDLE_MANIFEST)) {
    entries.push({ path: pathOf(path), kind: 'file', text: await textOf(runtime, path) });
  }
  entries.push(...walked.links.map((path): BundleEntry => ({ path: pathOf(path), kind: 'link', text: undefined })));
  entries.push(...walked.others.map((path): BundleEntry => ({ path: pathOf(path), kind: 'other', text: undefined })));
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

export function importLines(dir: string, manifest: BundleManifest, plan: ImportPlan, checks: ImportChecks, writes = false): string[] {
  const bytes = plan.files.reduce((sum, file) => sum + file.size, 0);
  const writer = manifest.writer === undefined ? '' : `, written by teamrig ${manifest.writer}`;
  const highest = plan.highestId === 0 ? 'none' : `T${plan.highestId}`;
  return [
    ...(writes ? [] : ['DRY RUN nothing is written']),
    `BUNDLE ${dir}: format ${manifest.format}${writer}; ${plan.files.length} file(s), ${bytes} byte(s); highest id ${highest}`,
    ...plan.teams.map((team) => `TEAM ${team.name}: ${placeOf(team)}, into ${team.folder}`),
    ...plan.tokens.map((token) => `TOKEN ${token.name} = ${token.path} (${token.from})`),
    ...checks.configs
      .filter((config) => config.gatedKeys.length > 0)
      .map((config) => `GATED ${config.team}: ${config.gatedKeys.join(', ')}: owner-gated keys, shown for the owner's check`),
    ...checks.detaches.flatMap((detach) => detachLines(detach).map((line) => `DETACH ${line}`)),
    ...checks.uncarried.map((mark) => `UNCARRIED ${mark.team} ${mark.task} ${mark.kind}: ${mark.detail}`),
    ...[...plan.refusals, ...checks.refusals].map((refusal) => `REFUSED ${refusal.subject}: ${refusal.reason}`),
  ];
}

export async function teamImport(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const dir = resolve(runtime.cwd, onePositional(args, 'dir'));
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const by = leadOnly(roster, callerOf(args.flags, runtime.env), 'imports a team');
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
  const plan = planImport({
    manifest,
    entries: await entriesOf(runtime, dir),
    teamsHere: await runtime.files.list(teamsFolder),
    kitHome,
    userHome: runtime.userHome,
    platform: runtime.platform,
    folderOf: (team) => join(teamsFolder, team),
    layout,
    map,
  });
  const now = new Date(runtime.clock.now());
  const day = teamZone(config, runtime).day(now);
  const checks = await checkImport({ plan, schema, day });
  importLines(dir, manifest, plan, checks, writes).forEach((line) => runtime.out.stdout(line));
  const refused = plan.refusals.length + checks.refusals.length;
  if (refused > 0) {
    throw new RefusedError(`the import stops: ${refused} refusal(s); nothing was written`);
  }
  if (writes) {
    await writeTeams(runtime, join(kitHome, STAGING_FOLDER, stampOf(now)), plan, importWrites({ plan, checks, manifestSha256: sha256, at: now.toISOString(), by }));
  }
  return EXIT.ok;
}

/**
 * The folder under the kit home where an import stages its teams before it moves them into place: outside the teams
 * folder, which reads each folder in it as a team.
 */
export const STAGING_FOLDER = 'import-staging';

/** A run's staging folder name: its start, with no character a file name refuses on any system. */
function stampOf(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

async function writeTeams(runtime: CliRuntime, staging: string, plan: ImportPlan, writes: readonly TeamImportWrites[]): Promise<void> {
  if ((await runtime.files.list(staging)).length > 0) {
    throw new RefusedError(`${staging} holds files already: another import runs, or one stopped there; nothing was written`);
  }
  const targets = plan.teams.map((team) => ({ team: team.name, folder: team.folder }));
  const applied = await applyImport({ files: runtime.files, staging, targets, writes });
  if (applied.kind === 'stopped') {
    throw new RefusedError(`the import stopped: ${applied.reason}`);
  }
  for (const written of writes) {
    runtime.out.stdout(`WROTE ${written.team}: ${written.files.length} file(s) and ${IMPORT_RECORD_PATH}`);
  }
}
