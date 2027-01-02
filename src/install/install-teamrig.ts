#!/usr/bin/env node
/**
 * teamrig's host-neutral install, for an AI CLI that loads no teamrig plugin: a person downloads this one file from the
 * release branch and runs `node install-teamrig.ts [--host <name>]... [--yes]`, or runs `npx teamrig install`, whose
 * npm package holds this file beside a package.json naming the release it was cut from. It keeps a shallow clone of the
 * public release branch at `<teamrig home>/install/teamrig` (TEAMRIG_HOME, else ~/.teamrig), the package's release by
 * its tag, the commit checked against the tag's, else the branch's head; a later run clones afresh and
 * swaps the new clone in, keeping the old one aside, and a folder there that is no git clone is refused. Then it runs
 * that install's own `teamrig kit install`, which copies it into the kit home as the release its tag and commit name
 * (the kit home a host's hook lines run from) and puts `teamrig` on the user's PATH as a plugin's session start does
 * (the kit home's bin folder added, every entry kept), then the kit launcher's `teamrig install`, which checks the
 * prerequisites and sets up the hooks and skills of every AI CLI found, or of each `--host` named, so a host that loads
 * no teamrig plugin also reads teamrig's skills, the guided team setup among them (T5641). Without --yes off a terminal
 * it writes nothing and clones nothing: it checks git, the install folder and the release's tag, and says what --yes
 * would do. Without --yes in a terminal it clones the release into a fresh staging folder, checks its commit, and lets
 * that release's `install --ask` preview and ask the one yes: on a yes it goes on as --yes does with that clone, on
 * anything else it removes the staging folder, so a person types one command and answers once (T7155).
 * The npm package's run clones nothing when the kit home runs its release already (it only runs the kit launcher's
 * `install`, a preview without --yes), and refuses a kit home running a newer one: an install never moves the kit down.
 *
 * The file imports only Node's own modules, since it runs before any teamrig is on the machine; for the same reason it
 * names no host: each host's words come from its adapter, through the kit's own `install`.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The public repository and the branch the release workflow publishes, with its built dist. */
export const RELEASE_REPO = 'https://github.com/teamrig/teamrig.git';
export const RELEASE_BRANCH = 'release';

/** What one program run gave: its exit code (-1 when it could not start) and its output. */
export interface InstallRun {
  readonly code: number;
  readonly out: string;
}

export type InstallRunner = (command: string, args: readonly string[]) => InstallRun;

export interface InstallInput {
  readonly kitHome: string;
  readonly platform: NodeJS.Platform;
  /** The node program running this script, which also runs the installed teamrig. */
  readonly nodePath: string;
  /**
   * The hosts to connect, as the kit launcher's `install --host` takes them, one run each; none runs one `install`, which
   * sets up every AI CLI teamrig ships an adapter for.
   */
  readonly hosts: readonly string[];
  readonly write: boolean;
  /** Whether a path exists. */
  readonly exists: (path: string) => boolean;
  /** Moves a folder; throws when it cannot. */
  readonly rename: (from: string, to: string) => void;
  /** The folder the script runs in, where Windows looks for a bare program before PATH. */
  readonly cwd: string;
  /** A name-safe time stamp for this run's new and old folders. */
  readonly stamp: string;
  /**
   * The release this script was cut from, when it runs from the npm package (its package.json beside it names the
   * version): the clone is that release's tag, not the branch's moving head. Undefined for the script run by its path.
   */
  readonly pinned: string | undefined;
  /** A file's text, undefined when it cannot be read: the kit home's `current` names the version in use. */
  readonly readText: (path: string) => string | undefined;
  /** Preview: after the stable install, the kit's own `kit update --channel preview` moves it to the preview release. */
  readonly channel: InstallChannel;
  /** False under --no-attestation, passed on to the preview update. */
  readonly attestation: boolean;
  /**
   * Whether the script's own input and output are both a terminal: only then does a run without --yes stage the release
   * and let it ask the person's yes; else it previews, cloning nothing.
   */
  readonly interactive: boolean;
  /** Runs a program on the script's own terminal (its input and output inherited), giving its exit code, -1 when killed. */
  readonly ask: InstallAsker;
  /** A name-safe random word, so two runs in one second never stage into the same folder. */
  readonly random: string;
  /** Creates a folder, its parents as needed; throws when the folder itself exists already. */
  readonly makeFolder: (path: string) => void;
  /** Removes a folder and all it holds. */
  readonly remove: (path: string) => void;
  /** The names in a folder, none when it cannot be read. */
  readonly list: (folder: string) => readonly string[];
}

export type InstallAsker = (command: string, args: readonly string[], cwd: string) => number;

/**
 * The exit code of a release's `teamrig install --ask` on a typed yes (EXIT.yes in src/cli/runtime.ts, which this file
 * cannot import as it runs before any teamrig is on the machine). No other run exits with it, so a no, a usage error of
 * a release that does not know --ask, or a killed run never reads as a yes.
 */
export const ASKED_YES = 10;

/** The name start of a folder a run stages a release in before the person's yes, under `<kit home>/install`. */
export const STAGING_PREFIX = 'staging-';

/** The names Windows would start for a bare `git` found in the current folder. */
const WINDOWS_PROGRAM_SUFFIXES = ['.exe', '.com', '.bat', '.cmd'];

export interface InstallReport {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

/** The release channels the kit follows: stable is the release branch's, preview the one `kit update` reaches. */
export const INSTALL_CHANNELS = ['stable', 'preview'] as const;

export type InstallChannel = (typeof INSTALL_CHANNELS)[number];

function isInstallChannel(name: string): name is InstallChannel {
  return INSTALL_CHANNELS.some((channel) => channel === name);
}

export type InstallArgs =
  | {
      readonly kind: 'args';
      readonly hosts: readonly string[];
      readonly write: boolean;
      readonly channel: InstallChannel;
      /** False under --no-attestation, which only the preview channel's `kit update` takes. */
      readonly attestation: boolean;
    }
  | { readonly kind: 'usage'; readonly problem: string }
  /** A first word other than `install`: a teamrig command, which the installed teamrig runs, not this script. */
  | { readonly kind: 'elsewhere'; readonly word: string };

/** The word the npm package's `npx teamrig install` puts first; the script run by its path takes it too. */
export const INSTALL_WORD = 'install';

export const USAGE =
  'usage: npx teamrig install [--host <name>]... [--yes] [--channel stable|preview [--no-attestation]]   (or: node install-teamrig.ts with the same arguments)';

/**
 * The script's arguments: an optional first word `install`, each `--host <name>`, `--yes`, `--channel <name>` and, with
 * the preview channel, `--no-attestation`. Any other first word is a teamrig command the installed teamrig runs;
 * anything else is a usage problem.
 */
export function parseInstallArgs(argv: readonly string[]): InstallArgs {
  const hosts: string[] = [];
  let write = false;
  let channel: InstallChannel = 'stable';
  let attestation = true;
  const first = argv[0];
  if (first !== undefined && !first.startsWith('-') && first !== INSTALL_WORD) {
    return { kind: 'elsewhere', word: first };
  }
  for (let index = first === INSTALL_WORD ? 1 : 0; index < argv.length; index += 1) {
    const word = argv[index];
    if (word === '--yes') {
      write = true;
    } else if (word === '--host') {
      const name = argv[index + 1];
      if (name === undefined || name.startsWith('--')) {
        return { kind: 'usage', problem: '--host needs a host name' };
      }
      hosts.push(name);
      index += 1;
    } else if (word === '--channel') {
      const name = argv[index + 1];
      if (name === undefined || !isInstallChannel(name)) {
        return { kind: 'usage', problem: `--channel takes ${INSTALL_CHANNELS.join(' or ')}` };
      }
      channel = name;
      index += 1;
    } else if (word === '--no-attestation') {
      attestation = false;
    } else {
      return { kind: 'usage', problem: `unknown argument ${word ?? ''}` };
    }
  }
  if (!attestation && channel !== 'preview') {
    return { kind: 'usage', problem: '--no-attestation goes only with --channel preview, whose update checks the attestation' };
  }
  return { kind: 'args', hosts, write, channel, attestation };
}

class InstallStop extends Error {}

/**
 * Installs or updates the clone, runs its teamrig, and connects each host. Stops at the first step that fails, with
 * what failed and what to do; a refusal leaves the folder it found as it was.
 *
 * It never runs git inside an install already there: anything under the teamrig home may have been changed since
 * (a hook or config in its .git runs in the person's own terminal, and a checkout keeps local edits), so every run
 * clones fresh into a sibling folder, checks it runs, and only then moves the old install aside, never deleting it.
 */
export function installTeamrig(input: InstallInput, run: InstallRunner): InstallReport {
  const path = input.platform === 'win32' ? win32 : posix;
  const lines: string[] = [];
  const must = (label: string, command: string, args: readonly string[]): string => {
    const { code, out } = run(command, args);
    if (code !== 0) {
      lines.push(`FAILED ${label} (exit ${code})${out === '' ? '' : `:\n${out}`}`);
      throw new InstallStop();
    }
    return out;
  };
  const refuse = (line: string): never => {
    lines.push(line);
    throw new InstallStop();
  };
  // The kit home's clones folder (core/home.ts KIT_CLONES_FOLDER, which the install guard keeps from sessions), spelled
  // here as this file imports nothing of teamrig's.
  const installFolder = path.join(input.kitHome, 'install');
  const clone = path.join(installFolder, 'teamrig');
  // Without --yes in a terminal, the release is staged and asks the person's yes itself (src/cli/terminal-yes.ts decides
  // who may answer); on that yes the run goes on as --yes does, with the staged clone, never cloning twice.
  const asking = !input.write && input.interactive;
  let writing = input.write;
  const staging = path.join(installFolder, `${STAGING_PREFIX}${input.stamp}-${input.random}`);
  let staged = false;
  const fresh = asking ? staging : `${clone}.new-${input.stamp}`;
  const aside = `${clone}.old-${input.stamp}`;
  const cliIn = (folder: string): string => path.join(folder, 'plugins', 'teamrig', 'dist', 'cli', 'main.js');
  const yes = (): readonly string[] => (writing ? ['--yes'] : []);
  const launcher = path.join(input.kitHome, 'bin', 'teamrig.mjs');
  const named = input.hosts.length === 0 ? [[]] : input.hosts.map((host) => ['--host', host]);
  const setUpHosts = (): void => {
    // The kit's own `install`, run by its launcher: the release the kit home runs (the preview one after a preview
    // update) checks the prerequisites and sets up every AI CLI, each the way its own adapter says, or each one named.
    for (const host of named) {
      lines.push(must([INSTALL_WORD, ...host].join(' '), input.nodePath, [launcher, INSTALL_WORD, ...host, ...yes()]));
    }
  };
  /**
   * The release's own `install --ask`, once per run setUpHosts makes, on the person's terminal: true only when each
   * exits ASKED_YES. Its cwd is the kit home, outside any clone, and nothing else of the release runs.
   */
  const askedYes = (cli: readonly string[], release: readonly string[]): boolean =>
    named.every((host) => input.ask(input.nodePath, [...cli, INSTALL_WORD, '--ask', ...release, ...host], input.kitHome) === ASKED_YES);
  /** Removes a staging folder, only one directly under the install folder whose name starts STAGING_PREFIX. */
  const removeStaging = (folder: string): void => {
    if (path.dirname(folder) !== installFolder || !path.basename(folder).startsWith(STAGING_PREFIX)) {
      lines.push(`KEPT ${folder}: not a staging folder of ${installFolder}`);
      return;
    }
    try {
      input.remove(folder);
    } catch (error) {
      lines.push(`KEPT ${folder}: it could not be removed (${String(error)}); delete it by hand`);
    }
  };
  const updateToPreview = (cli: readonly string[]): void => {
    if (input.channel === 'preview') {
      // The kit's own update finds the preview release, checks its attestation unless the person turned that off, and
      // never moves the kit down.
      const unchecked = input.attestation ? [] : ['--no-attestation'];
      lines.push(must('kit update --channel preview', input.nodePath, [...cli, 'kit', 'update', '--channel', 'preview', ...unchecked, ...yes()]));
    }
  };
  const notAnswered = (): InstallReport => {
    lines.push('', nextStep(input));
    return { ok: true, lines };
  };
  try {
    if (input.platform === 'win32') {
      // Windows starts a bare program from the current folder before PATH, so a downloaded git.exe would run.
      const planted = WINDOWS_PROGRAM_SUFFIXES.map((suffix) => path.join(input.cwd, `git${suffix}`)).find(input.exists);
      if (planted !== undefined) {
        refuse(`REFUSED ${planted} would run as git; run this from your home folder (cd ~) instead`);
      }
    }
    if (writing || asking) {
      // A run stopped mid-way (a killed terminal) leaves its staging folder; a preview off a terminal writes nothing.
      input.list(installFolder).filter((name) => name.startsWith(STAGING_PREFIX)).forEach((name) => removeStaging(path.join(installFolder, name)));
    }
    const inUse = input.pinned === undefined || !input.exists(launcher) ? undefined : kitVersionOf(input.readText(path.join(input.kitHome, 'current')));
    if (input.pinned !== undefined && inUse !== undefined) {
      const order = compareReleases(inUse, input.pinned);
      if (order > 0 && input.channel === 'stable') {
        refuse(`REFUSED the kit home runs teamrig ${inUse}, newer than this installer's ${input.pinned}; an install never moves it down (teamrig kit use <version> does); nothing changed`);
      }
      if (order >= 0) {
        // The release is in the kit home already: no clone, only the hosts (so a CLI installed since is set up too),
        // after the kit's own preview update when that channel is asked for. In a terminal its own install asks.
        lines.push(`UNCHANGED teamrig ${inUse} is installed in ${input.kitHome} already; nothing cloned`);
        if (asking) {
          if (!askedYes([launcher], [])) {
            return notAnswered();
          }
          writing = true;
        }
        updateToPreview([launcher]);
        setUpHosts();
        lines.push('', nextStep(input, writing));
        return { ok: true, lines };
      }
    }
    must('git is needed: install it from https://git-scm.com', 'git', ['--version']);
    const present = input.exists(clone);
    if (present && !input.exists(path.join(clone, '.git'))) {
      refuse(`REFUSED ${clone} exists and is not a teamrig install; move it away and run this again`);
    }
    const kept = asking ? `${fresh} is removed; nothing changed` : `it stays in ${fresh}; the install in use is unchanged`;
    const pinnedTag = input.pinned === undefined ? undefined : `v${input.pinned}`;
    let tagCommit: string | undefined;
    if (pinnedTag !== undefined) {
      const listing = must(`list the release tag ${pinnedTag}`, 'git', ['ls-remote', RELEASE_REPO, `refs/tags/${pinnedTag}`]);
      tagCommit = tagCommitOf(listing, pinnedTag) ?? refuse(`FAILED ${RELEASE_REPO} has no tag ${pinnedTag}, the release this installer was cut from; nothing changed`);
    }
    if (!writing && !asking) {
      // A preview writes nothing, a clone included: the release's own install previews its hosts once it is the kit's.
      lines.push(
        `WOULD ${present ? 'update' : 'clone'} ${RELEASE_REPO} (${pinnedTag ?? RELEASE_BRANCH}) into ${clone}, install it into the kit home ${input.kitHome}` +
          `${input.channel === 'preview' ? ', update the kit to the preview release' : ''} and set up ${input.hosts.length === 0 ? 'every AI CLI found' : input.hosts.join(', ')}`,
      );
      return notAnswered();
    }
    if (asking) {
      // A folder of its own, made fresh: one there already (another run's) is never cloned into or removed by this run.
      try {
        input.makeFolder(staging);
      } catch (error) {
        refuse(`FAILED make the staging folder ${staging}: ${String(error)}; nothing changed`);
      }
      staged = true;
    }
    if (pinnedTag === undefined) {
      must('clone the release branch', 'git', ['clone', '-q', '--depth', '1', '--branch', RELEASE_BRANCH, RELEASE_REPO, fresh]);
    } else {
      must(`clone the release ${pinnedTag}`, 'git', ['-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', pinnedTag, RELEASE_REPO, fresh]);
    }
    // The new clone is this run's own, so git runs in it; never in an install already there. Its commit is checked
    // before any of its code runs, `--version` included: a tag moved since the listing runs nothing it names.
    const commit = must(`read the new clone's commit (${kept})`, 'git', ['-C', fresh, 'rev-parse', 'HEAD']).trim();
    if (tagCommit !== undefined && commit !== tagCommit) {
      refuse(`FAILED the clone of ${pinnedTag ?? ''} is at ${commit}, not the tag's commit ${tagCommit}; ${kept}`);
    }
    const version = must(`run the new teamrig (${kept})`, input.nodePath, [cliIn(fresh), '--version']);
    const tag = releaseTagOf(version) ?? refuse(`FAILED the new teamrig printed no version (${version}); ${kept}`);
    if (pinnedTag !== undefined && tag !== pinnedTag) {
      refuse(`FAILED the new teamrig printed ${version.trim()}, not ${pinnedTag}, the release this installer was cut from; ${kept}`);
    }
    if (asking) {
      // The checked release asks; a release that does not know --ask exits 64 and reads as no, as does a killed run.
      if (!askedYes([cliIn(fresh)], ['--tag', tag, '--commit', commit])) {
        removeStaging(staging);
        staged = false;
        return notAnswered();
      }
      writing = true;
    }
    if (present) {
      moveOrStop(input, clone, aside, lines);
    }
    try {
      input.rename(fresh, clone);
    } catch (error) {
      if (present) {
        moveOrStop(input, aside, clone, lines);
      }
      refuse(`FAILED move ${fresh} to ${clone}: ${String(error)}; the install in use is unchanged`);
    }
    staged = false;
    lines.push(`${present ? 'UPDATED' : 'CLONED'} ${RELEASE_REPO} (${pinnedTag ?? RELEASE_BRANCH}) into ${clone}`, version);
    if (present) {
      lines.push(`KEPT the old install at ${aside}: delete it once this one works`);
    }
    const plugin = path.join(clone, 'plugins', 'teamrig');
    const cli = cliIn(clone);
    // Before any host's hooks: the hosts are set up by the kit launcher, whose release this puts in the kit home.
    lines.push(must('kit install', input.nodePath, [cli, 'kit', 'install', '--tag', tag, '--commit', commit, ...yes()]));
    updateToPreview([cli]);
    setUpHosts();
    lines.push('', `teamrig is installed at ${plugin}.`, nextStep(input, writing));
    return { ok: true, lines };
  } catch (error) {
    if (staged) {
      removeStaging(staging);
    }
    if (error instanceof InstallStop) {
      return { ok: false, lines };
    }
    throw error;
  }
}

/** The release tag of what `teamrig --version` printed (`teamrig 1.2.3` gives `v1.2.3`); undefined for any other output. */
export function releaseTagOf(printed: string): string | undefined {
  const version = /^teamrig (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(printed.trim())?.[1];
  return version === undefined ? undefined : `v${version}`;
}

/**
 * The commit `tag` names in a `git ls-remote` listing: an annotated tag's peeled `^{}` line, else the tag's own line;
 * undefined when the listing names no such tag.
 */
export function tagCommitOf(listing: string, tag: string): string | undefined {
  const commits = new Map<string, string>();
  for (const line of listing.split(/\r?\n/u)) {
    const match = /^([0-9a-f]{40})\s+(\S+)$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      commits.set(match[2], match[1]);
    }
  }
  return commits.get(`refs/tags/${tag}^{}`) ?? commits.get(`refs/tags/${tag}`);
}

/** The release version a kit home's `current` line names (MAJOR.MINOR.PATCH, as the kit writes it), else undefined. */
export function kitVersionOf(text: string | undefined): string | undefined {
  const line = text?.trim();
  return line !== undefined && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(line) ? line : undefined;
}

/**
 * Negative when release `a` comes before `b`, zero when the same, positive after: MAJOR.MINOR.PATCH compared as numbers,
 * a prerelease before its release, two prereleases of one release by their dot-separated parts (numbers as numbers).
 */
export function compareReleases(a: string, b: string): number {
  const split = (version: string): { readonly core: readonly number[]; readonly pre: string | undefined } => {
    const dash = version.indexOf('-');
    const core = (dash === -1 ? version : version.slice(0, dash)).split('.').map(Number);
    return { core, pre: dash === -1 ? undefined : version.slice(dash + 1) };
  };
  const left = split(a);
  const right = split(b);
  for (let index = 0; index < 3; index += 1) {
    const step = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (step !== 0) return step;
  }
  if (left.pre === right.pre) return 0;
  if (left.pre === undefined) return 1;
  if (right.pre === undefined) return -1;
  return left.pre.localeCompare(right.pre, 'en', { numeric: true });
}

/** The package name whose package.json, beside the script, pins the release it installs. */
export const PACKAGE_NAME = 'teamrig';

/**
 * The version a package.json text names when it is this npm package's (named `teamrig`, a release version), else
 * undefined: a file that does not parse or names another package pins nothing.
 */
export function pinnedVersionOf(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('name' in parsed) || !('version' in parsed)) return undefined;
  const { name, version } = parsed;
  if (name !== PACKAGE_NAME || typeof version !== 'string') return undefined;
  return releaseTagOf(`teamrig ${version}`) === undefined ? undefined : version;
}

/** Moves a folder, or stops the install naming the move that failed. */
function moveOrStop(input: InstallInput, from: string, to: string, lines: string[]): void {
  try {
    input.rename(from, to);
  } catch (error) {
    lines.push(`FAILED move ${from} to ${to}: ${String(error)}`);
    throw new InstallStop();
  }
}

/** A time stamp safe in a folder name on every OS, such as 20261125T183005Z. */
export function folderStamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function nextStep(input: InstallInput, wrote: boolean = input.write): string {
  return wrote
    ? 'Then open each host and trust teamrig\'s hooks where it asks. Once a team is set up, type `teamrig automode install --yes` once on this machine, ' +
        'so its sessions run teamrig commands without a prompt, in auto mode too. Run this script again after each teamrig release.'
    : 'Nothing was written to the kit home or the hosts yet: run it again with --yes to write them.';
}

/** Runs a program to its end with no shell and no window, giving its exit code and both output streams. */
export function runProgram(command: string, args: readonly string[]): InstallRun {
  const result = spawnSync(command, args, { encoding: 'utf8', shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error === undefined ? '' : String(result.error)}`.trim();
  return { code: result.status ?? -1, out };
}

/**
 * Runs a program to its end on this script's own terminal, with no shell: its input and output are the script's, so its
 * own check of who runs it sees the real terminal. Gives its exit code, -1 when it could not start or was killed.
 */
export function askProgram(command: string, args: readonly string[], cwd: string): number {
  // Shown on purpose: it asks the person's yes on this terminal; windowsHide would start it with no console to ask on.
  return spawnSync(command, args, { cwd, shell: false, stdio: 'inherit' }).status ?? -1;
}

/** Creates a folder, its parents as needed, failing when the folder itself exists: a run never shares another's. */
export function makeFolderAlone(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(path);
}

/** The names in a folder, none when it is missing or cannot be read. */
export function namesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/** TEAMRIG_HOME when it names a folder, else ~/.teamrig, as teamrig itself resolves its home. */
export function kitHomeOf(named: string | undefined, platform: NodeJS.Platform, home: string = homedir()): string {
  return named !== undefined && named.trim() !== '' ? named : (platform === 'win32' ? win32 : posix).join(home, '.teamrig');
}

/**
 * What a run naming a teamrig command prints: this script only installs, and the installed teamrig, on PATH from the kit
 * home's bin folder, runs the command. A package installed globally puts this script on PATH as `teamrig` too, where
 * it can come before the kit home's, so the text names the real one's folder.
 */
export function elsewhereText(word: string, kitHome: string, platform: NodeJS.Platform): string {
  const bin = (platform === 'win32' ? win32 : posix).join(kitHome, 'bin');
  return [
    `teamrig ${word}: this is teamrig's installer, which runs no teamrig command; it only installs (npx teamrig ${INSTALL_WORD}).`,
    `The installed teamrig runs ${word}: it is in ${bin}, which the install puts on your PATH; open a new terminal and run teamrig ${word}.`,
    `If this installer comes first on your PATH (a global npm install of teamrig), remove it with npm uninstall -g teamrig.`,
  ].join('\n');
}

/** A file's text, or undefined when it cannot be read (most often: there is none). */
export function textOrNone(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function isEntry(): boolean {
  const started = process.argv[1];
  return started !== undefined && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(import.meta.url));
}

/** What one run of the script reads from its machine and where it prints. */
export interface InstallEnvironment {
  readonly teamrigHome: string | undefined;
  readonly platform: NodeJS.Platform;
  readonly nodePath: string;
  readonly home: string;
  readonly exists: (path: string) => boolean;
  readonly rename: (from: string, to: string) => void;
  readonly cwd: string;
  readonly now: Date;
  readonly run: InstallRunner;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  /** The text of the package.json beside the script, the npm package's; undefined when there is none. */
  readonly packageText: string | undefined;
  readonly readText: (path: string) => string | undefined;
  readonly interactive: boolean;
  readonly ask: InstallAsker;
  readonly random: string;
  readonly makeFolder: (path: string) => void;
  readonly remove: (path: string) => void;
  readonly list: (folder: string) => readonly string[];
}

/** The script's whole run from its arguments: 0 installed, 1 a step failed or was refused, 2 a usage problem. */
export function runInstall(argv: readonly string[], env: InstallEnvironment): number {
  const parsed = parseInstallArgs(argv);
  if (parsed.kind === 'usage') {
    env.printError(`${parsed.problem}\n${USAGE}`);
    return 2;
  }
  const kitHome = kitHomeOf(env.teamrigHome, env.platform, env.home);
  if (parsed.kind === 'elsewhere') {
    env.printError(elsewhereText(parsed.word, kitHome, env.platform));
    return 2;
  }
  const report = installTeamrig(
    {
      kitHome,
      platform: env.platform,
      nodePath: env.nodePath,
      hosts: parsed.hosts,
      write: parsed.write,
      exists: env.exists,
      rename: env.rename,
      cwd: env.cwd,
      stamp: folderStamp(env.now),
      pinned: pinnedVersionOf(env.packageText),
      readText: env.readText,
      channel: parsed.channel,
      attestation: parsed.attestation,
      interactive: env.interactive,
      ask: env.ask,
      random: env.random,
      makeFolder: env.makeFolder,
      remove: env.remove,
      list: env.list,
    },
    env.run,
  );
  report.lines.forEach((line) => (report.ok ? env.print(line) : env.printError(line)));
  return report.ok ? 0 : 1;
}

// Own process on purpose: the install script's entry, run as its own process.
if (isEntry()) {
  // Windows then finds a bare program (git) on PATH only, never in the folder it runs in: cli/program-lookup.ts's
  // rule, repeated here because this file imports only Node's modules (T5233).
  if (process.platform === 'win32') {
    process.env['NoDefaultCurrentDirectoryInExePath'] ??= '1';
  }
  process.exit(
    runInstall(process.argv.slice(2), {
      teamrigHome: process.env['TEAMRIG_HOME'],
      platform: process.platform,
      nodePath: process.execPath,
      home: homedir(),
      exists: existsSync,
      rename: renameSync,
      cwd: process.cwd(),
      now: new Date(),
      run: runProgram,
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
      packageText: textOrNone(join(dirname(fileURLToPath(import.meta.url)), 'package.json')),
      readText: textOrNone,
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      ask: askProgram,
      random: randomBytes(4).toString('hex'),
      makeFolder: makeFolderAlone,
      remove: (path) => rmSync(path, { recursive: true, force: true }),
      list: namesIn,
    }),
  );
}
