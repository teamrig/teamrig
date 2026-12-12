import { basename, dirname, join, posix, relative, sep, win32 } from 'node:path';
import type { Files } from '../core/files.ts';
import type { PathProbe } from '../core/path-probe.ts';
import { isAtOrBelow, pathKey, samePath } from '../core/paths.ts';
import { foldersUp } from '../doctor/context-files.ts';
import type { HostPaths } from '../ports/host/index.ts';
import { NESTED_FOLDERS_MAX, nestedInstructions } from '../rules/places.ts';

/** The parts of an AI CLI's setup, each kept under `files/<kind>/` in a setup backup. */
export const SETUP_KINDS = ['user', 'project', 'parents', 'memory', 'team-skills'] as const;
export type SetupKind = (typeof SETUP_KINDS)[number];

/** Where a setup lives: the AI CLI it is of, that one's own folder, the project its sessions start in and the team's own skills folder. */
export interface SetupLocations {
  /** The id of the AI CLI whose setup it is: its paths name the setup's files. */
  readonly host: string;
  /** That AI CLI's own folder for the person (`HostPaths.home`) when the setup was found. */
  readonly hostHome: string;
  readonly project: string;
  /**
   * The team's skills folder (`paths.skills`) when it is not the AI CLI's own, which the user kind keeps: the folder
   * setup scan reads and a slimming parks skills from. Undefined without a team or with the default folder.
   */
  readonly teamSkills: string | undefined;
}

/**
 * The AI CLI a setup is of, as one run reads its places. A restore takes the paths of the AI CLI its backup names, not
 * the run's own, so it writes back where that one reads its files.
 */
export interface SetupHost {
  readonly paths: HostPaths;
  readonly userHome: string;
  /** Whose rules a place is compared by: a Windows path matches in any case and with either separator. */
  readonly platform: NodeJS.Platform;
}

/** The folder beside a skills folder that a slimming parks its unused skills in: teamrig's own, on every AI CLI. */
const PARKED_SKILLS = 'skills-parked';

function parkedBeside(skills: string, platform: NodeJS.Platform): string {
  const on = pathsOn(platform);
  return on.join(on.dirname(skills), PARKED_SKILLS);
}

/** The places of one kind, and the folder its files are kept below. */
interface KindPlaces {
  readonly root: string;
  readonly places: readonly string[];
}

/** The places of a setup's user, project and memory kinds. */
interface HostPlaces {
  readonly user: KindPlaces;
  readonly project: KindPlaces;
  readonly memory: string | undefined;
}

/** How the platform a setup is of spells a path, whichever platform this run is on. */
function pathsOn(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/** The deepest folder holding every path, compared by the platform's rules. */
function commonFolder(first: string, rest: readonly string[], platform: NodeJS.Platform): string {
  const { dirname: up } = pathsOn(platform);
  return rest.reduce((common, path) => {
    let folder = common;
    while (!isAtOrBelow(path, folder, platform) && up(folder) !== folder) {
      folder = up(folder);
    }
    return folder;
  }, first);
}

/**
 * The places the AI CLI of `host` reads the setup at `at` from. A person's places move with the AI CLI's own folder
 * (a variable that moves it moves them all), so each is the run's place moved onto the folder the setup recorded: a
 * backup made with that folder elsewhere still restores where it was made. The user kind is kept below the deepest
 * folder holding them all, which is the AI CLI's own folder where every one is inside it.
 */
function hostPlaces(host: SetupHost, at: SetupLocations): HostPlaces {
  const { paths, userHome, platform } = host;
  const on = pathsOn(platform);
  const home = paths.home(userHome);
  const moved = (place: string): string => on.join(at.hostHome, on.relative(home, place));
  const skills = paths.skills(userHome);
  const agents = paths.userAgents(userHome);
  const user = [
    paths.userInstructions(userHome),
    paths.userSettings(userHome),
    paths.userRules(userHome),
    skills,
    parkedBeside(skills, platform),
    ...(agents === undefined ? [] : [agents]),
    ...paths.userSetupExtras(userHome),
  ].map(moved);
  const projectSkills = paths.projectSkills(at.project);
  const project = [
    ...paths.folderInstructions(at.project),
    ...paths.folderSettings(at.project).map((settings) => settings.path),
    paths.projectRules(at.project),
    projectSkills,
    parkedBeside(projectSkills, platform),
    paths.projectAgents(at.project),
    ...paths.projectSetupExtras(at.project),
  ];
  const memory = paths.memoryFolder(userHome, at.project);
  return {
    user: { root: commonFolder(at.hostHome, user, platform), places: user },
    project: { root: at.project, places: project },
    memory: memory === undefined ? undefined : moved(memory),
  };
}

/** {@link SetupLocations.teamSkills} for a team whose skills folder is `skills`: undefined when that is the AI CLI's own `hostSkills`. */
export function teamSkillsOf(skills: string | undefined, hostSkills: string): string | undefined {
  return skills === undefined || pathKey(skills) === pathKey(hostSkills) ? undefined : skills;
}

/** The folders the team-skills kind keeps, below the folder that holds the team's skills folder. */
function teamSkillsFolders(teamSkills: string): readonly string[] {
  return [basename(teamSkills), PARKED_SKILLS];
}

/** One file of the setup: where it is, and where a backup keeps it (`files/<kind>/<its path below the kind's folder, with />`). */
export interface SetupFile {
  readonly kind: SetupKind;
  readonly source: string;
  readonly stored: string;
}

/** A folder the walk did not enter, and why. */
export interface SkippedFolder {
  readonly path: string;
  readonly why: string;
}

export interface SetupPlaces {
  /** Each setup file once: a path two kinds name (the project is the home folder) counts for the first. */
  readonly files: readonly SetupFile[];
  /** The named files and folders that are not there, so a backup records that they were looked for. */
  readonly absent: readonly string[];
  readonly skipped: readonly SkippedFolder[];
}

export interface PlacePorts {
  readonly files: Files;
  readonly probe: PathProbe;
}

/** Folders a walk never enters: what they hold is not setup, and can be large. */
const SKIPPED_NAMES: ReadonlyMap<string, string> = new Map([
  ['node_modules', 'installed packages'],
  ['.git', 'version control'],
]);

/** How many folders deep a walk goes below a named folder, so a link that loops back ends. */
export const WALK_DEPTH = 12;

/** Every file below `folder` (itself `depth` folders below a named one), sorted per folder, entering none in SKIPPED_NAMES. */
async function walk(ports: PlacePorts, folder: string, depth: number, found: string[], skipped: SkippedFolder[]): Promise<void> {
  for (const name of (await ports.files.list(folder)).sort()) {
    const path = join(folder, name);
    const kind = await ports.probe.kind(path);
    if (kind === 'file') {
      found.push(path);
    } else if (kind === 'folder') {
      const why = SKIPPED_NAMES.get(name) ?? (depth === WALK_DEPTH ? `deeper than ${WALK_DEPTH} folders` : undefined);
      if (why === undefined) {
        await walk(ports, path, depth + 1, found, skipped);
      } else {
        skipped.push({ path, why });
      }
    }
  }
}

/** The path below `root`, with forward slashes on every platform. */
function below(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

/**
 * The files of the setup at `at`, as the AI CLI of `host` names them: the person's own instruction file, settings,
 * rules, skills and the skills parked beside them, agent types and the AI CLI's other setup places; the project's
 * instruction files (its folders' too, as the rules scan finds them), settings, rules, skills, agent types and other
 * places; the instruction files of each folder above the project; the project's memory folder; the team's own skills
 * folder and the parked skills beside it.
 */
export async function findSetupPlaces(ports: PlacePorts, host: SetupHost, at: SetupLocations): Promise<SetupPlaces> {
  const places = hostPlaces(host, at);
  const instructionsIn = (folder: string): readonly string[] => host.paths.folderInstructions(folder);
  const files: SetupFile[] = [];
  const absent: string[] = [];
  const skipped: SkippedFolder[] = [];
  const seen = new Set<string>();
  const missing = new Set<string>();
  const add = (kind: SetupKind, root: string, prefix: string, path: string): void => {
    const key = pathKey(path);
    if (!seen.has(key)) {
      seen.add(key);
      files.push({ kind, source: path, stored: `${prefix}/${below(root, path)}` });
    }
  };
  const notThere = (path: string): void => {
    const key = pathKey(path);
    if (!missing.has(key)) {
      missing.add(key);
      absent.push(path);
    }
  };
  /** Each place a file, or a folder whose every file is kept; one outside its kind's folder is skipped, as no stored path names it. */
  const named = async (kind: SetupKind, { root, places: paths }: KindPlaces): Promise<void> => {
    const prefix = `files/${kind}`;
    for (const path of paths) {
      if (!isAtOrBelow(path, root, host.platform)) {
        skipped.push({ path, why: `outside ${root}, the folder its kind is kept below` });
        continue;
      }
      const found = await ports.probe.kind(path);
      if (found === 'file') {
        add(kind, root, prefix, path);
      } else if (found === 'folder') {
        const inside: string[] = [];
        await walk(ports, path, 0, inside, skipped);
        inside.forEach((file) => add(kind, root, prefix, file));
      } else {
        notThere(path);
      }
    }
  };

  await named('user', places.user);
  await named('project', places.project);
  const nested = await nestedInstructions(ports.files, ports.probe, at.project, instructionsIn);
  nested.paths.forEach((path) => add('project', at.project, 'files/project', path));
  if (nested.capped) {
    skipped.push({ path: at.project, why: `instruction files looked for in the first ${NESTED_FOLDERS_MAX} folders below it only` });
  }
  const parents = foldersUp(at.project).slice(1);
  for (const [index, folder] of parents.entries()) {
    for (const path of instructionsIn(folder)) {
      if ((await ports.probe.kind(path)) === 'file') {
        add('parents', folder, `files/parents/${index + 1}`, path);
      }
    }
  }
  if (places.memory !== undefined) {
    await named('memory', { root: places.memory, places: [places.memory] });
  }
  if (at.teamSkills !== undefined) {
    const root = dirname(at.teamSkills);
    await named('team-skills', { root, places: teamSkillsFolders(at.teamSkills).map((name) => join(root, name)) });
  }
  return { files, absent, skipped };
}

/** A stored path's parts after `files/<kind>/`: none empty, `.` or `..`, and no backslash that a Windows path would split on. */
function safeParts(parts: readonly string[]): boolean {
  return parts.length > 0 && parts.every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes('\\'));
}

/** Whether `path` is an instruction file the AI CLI reads in its own folder or one above it, up to `top`. */
function isInstructionFileBelow(host: SetupHost, top: string, path: string): boolean {
  const { dirname: up } = pathsOn(host.platform);
  for (let folder = up(path); isAtOrBelow(folder, top, host.platform); folder = up(folder)) {
    if (host.paths.folderInstructions(folder).some((file) => samePath(file, path, host.platform))) {
      return true;
    }
    if (up(folder) === folder) {
      return false;
    }
  }
  return false;
}

/**
 * Where a file a backup keeps under `stored` belongs for the setup at `at`, or undefined when `stored` is not a path
 * {@link findSetupPlaces} makes for the AI CLI of `host`: one at or below a place of its kind, or an instruction file
 * of a folder in the project or above it. A restore writes only there, so an edited manifest cannot aim it at a file
 * beside the setup in the same folder. Paths compare by the setup's platform: a Windows path matches in any case and
 * with either separator.
 */
export function sourceOfStored(host: SetupHost, at: SetupLocations, stored: string): string | undefined {
  const [top, kind, ...rest] = stored.split('/');
  if (top !== 'files') {
    return undefined;
  }
  const on = pathsOn(host.platform);
  if (kind === 'parents') {
    const [levels, ...parts] = rest;
    const folder = levels !== undefined && /^[1-9]\d*$/.test(levels) ? foldersUp(at.project)[Number(levels)] : undefined;
    if (folder === undefined || !safeParts(parts)) {
      return undefined;
    }
    const path = on.join(folder, ...parts);
    return host.paths.folderInstructions(folder).some((file) => samePath(file, path, host.platform)) ? path : undefined;
  }
  if (kind === 'team-skills') {
    // The kind's root holds the team's whole home, so only its two folders are a place a restore may write.
    const teamSkills = at.teamSkills;
    const [folder] = rest;
    const kept = teamSkills !== undefined && folder !== undefined && teamSkillsFolders(teamSkills).includes(folder);
    return kept && safeParts(rest) ? on.join(on.dirname(teamSkills), ...rest) : undefined;
  }
  if (!safeParts(rest)) {
    return undefined;
  }
  const places = hostPlaces(host, at);
  const within = (root: string, named: readonly string[]): string | undefined => {
    const path = on.join(root, ...rest);
    return named.some((place) => isAtOrBelow(path, place, host.platform)) ? path : undefined;
  };
  if (kind === 'user') {
    return within(places.user.root, places.user.places);
  }
  if (kind === 'project') {
    const path = on.join(at.project, ...rest);
    return within(at.project, places.project.places) ?? (isInstructionFileBelow(host, at.project, path) ? path : undefined);
  }
  return kind === 'memory' && places.memory !== undefined ? within(places.memory, [places.memory]) : undefined;
}
