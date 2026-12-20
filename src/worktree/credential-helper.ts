import { isAbsolute } from 'node:path';
import type { HelperScope, HelperSkip } from '../core/git-credential.ts';
import { isAtOrBelow } from '../core/paths.ts';
import { foreignNodeOptions } from '../exec/node-launch.ts';
import { posixQuote } from '../open/quote.ts';
import type { WorktreeGit } from './git.ts';

/**
 * Makes teamrig git's credential helper for one host in a repository's own config, so git there takes the key teamrig
 * saved for the repository's owner (`teamrig git-credential`) instead of the machine's login. Provider-neutral: which
 * remote URLs get the helper, and under which URL prefix, is the connector's (`HelperScopeOf`).
 *
 * The helper list for the prefix is reset first (an empty value), so a helper set in the user's or the system's
 * config (the OS's manager, another tool's) never answers after teamrig's; teamrig runs by the absolute paths of the
 * Node.js program and the script running now, refused when either is relative or inside one of the repository's
 * worktrees, where a branch could replace it; and git sends the repository's path, which the helper picks the key by.
 * The repository's config is shared by all its worktrees, so wiring one wires them all, and doing it again changes
 * nothing.
 */

/** The scope teamrig's helper serves for a remote URL, or why it serves none there (left as git had it). */
export type HelperScopeOf = (remoteUrl: string) => Promise<HelperScope | HelperSkip>;

/** The git steps the wiring takes. */
export type HelperGit = Pick<WorktreeGit, 'worktrees' | 'originUrl' | 'setLocalConfig' | 'localConfigMatching'>;

export interface HelperRequest {
  /** The repository's main checkout, where git runs. */
  readonly mainDir: string;
  /** The Node.js program, its options and the teamrig script, the words the helper line runs before its own. */
  readonly node: string;
  readonly execArgv: readonly string[];
  readonly script: string;
  readonly platform: NodeJS.Platform;
}

export type HelperEnd =
  | { readonly kind: 'wired'; readonly line: string }
  | { readonly kind: 'skipped'; readonly why: string }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'failed'; readonly why: string };

/** The `credential.helper` value git runs through its shell, with the operation added: `!'<node>' ... '<script>' git-credential`. */
export function helperLine(request: Pick<HelperRequest, 'node' | 'execArgv' | 'script'>): string {
  return `!${[request.node, ...request.execArgv, request.script].map(posixQuote).join(' ')} git-credential`;
}

/**
 * The script the helper line names: the kit launcher (`<kit home>/bin/teamrig.mjs`) when it is there, else the script
 * running now. The launcher's path names no version and runs the kit's current one, so the line keeps working after an
 * update removes the folder of the version that wrote it; the script running now lives in that folder, or in the AI
 * CLI's plugin cache, which an update prunes too (#3693). Without a kit launcher (teamrig run from a checkout of its own
 * source) the script running now is all there is.
 */
export function helperScriptOf(running: string, launcher: string | undefined): string {
  return launcher ?? running;
}

/** What the helper's ports are. */
export interface HelperPorts {
  readonly git: HelperGit;
  readonly scopeOf: HelperScopeOf;
}

/** Wires the helper in `request.mainDir`'s repository, when its origin is one the scope serves. */
export async function wireCredentialHelper(request: HelperRequest, ports: HelperPorts): Promise<HelperEnd> {
  const scope = await scopeAt(request.mainDir, ports);
  return 'skip' in scope ? { kind: 'skipped', why: scope.skip } : wireScope(request, scope, ports.git);
}

/** The keys of git's credential helper lists in a repository's own config, for every URL prefix. */
const HELPER_KEYS = String.raw`^credential\..+\.helper$`;

/**
 * Writes the helper line `request` makes in place of each teamrig line in the repository's own helper lists that names
 * another script, as one written before the kit launcher was named, or by an older version whose folder an update
 * removed (#3693): run at each session start, so a repository wired by an older teamrig works again without a new
 * worktree. It asks for no scope, so no key and no network: a line teamrig wrote was checked against its key when it
 * was written, and only the script it runs changes. Every other value of a list, as a helper the user or another tool
 * set, stays where it is; a list already naming the script is not written.
 */
export function rewireStaleHelper(request: HelperRequest, git: HelperGit): HelperEnd {
  const { mainDir } = request;
  const entries = git.localConfigMatching(mainDir, HELPER_KEYS);
  if (entries === undefined) {
    return { kind: 'skipped', why: `git could not read the credential helpers of ${mainDir}` };
  }
  const line = helperLine(request);
  const stale = [...new Set(entries.filter(({ value }) => isStaleLine(value, request.script)).map(({ key }) => key))];
  if (stale.length === 0) {
    return { kind: 'skipped', why: `no credential helper of ${mainDir} runs a teamrig other than ${request.script}` };
  }
  const problem = optionsProblem(request.execArgv) ?? programPlaceProblem(request, git.worktrees(mainDir));
  if (problem !== undefined) {
    return { kind: 'refused', why: problem };
  }
  for (const key of stale) {
    const values = entries.filter((entry) => entry.key === key).map(({ value }) => (teamrigHelperScript(value) === undefined ? value : line));
    // The line once, where the first teamrig value was: a list holding an old line beside the new one gets no second copy.
    const [first, ...more] = values.filter((value, at) => value !== line || values.indexOf(line) === at);
    // A key is stale only through a value of its own, so it has a first value.
    if (first === undefined) {
      continue;
    }
    const set = git.setLocalConfig(mainDir, key, [first, ...more]);
    if (!set.ok) {
      return { kind: 'failed', why: `git config --local ${key} in ${mainDir}: ${set.reason}` };
    }
  }
  return { kind: 'wired', line: `git's credential helper in ${mainDir} (${stale.join(', ')}) now runs ${request.script}, in every worktree of the repository` };
}

/** Whether `value` is a teamrig helper line naming another script than `script`. */
function isStaleLine(value: string, script: string): boolean {
  const named = teamrigHelperScript(value);
  return named !== undefined && named !== script;
}

/** A quoted word as {@link helperLine} writes it: `'...'`, a quote inside as `'\''`. */
const QUOTED_WORD = String.raw`'(?:[^']|'\\'')*'`;
/** A whole line {@link helperLine} writes: `!` and quoted words, then ` git-credential`. */
const TEAMRIG_LINE = new RegExp(String.raw`^!${QUOTED_WORD}(?: ${QUOTED_WORD})* git-credential$`, 'u');
const LAST_WORD = new RegExp(String.raw`(${QUOTED_WORD}) git-credential$`, 'u');

/**
 * The script a helper value made by {@link helperLine} names, or undefined for any other value: a line not shaped as
 * teamrig writes it (`!gh auth git-credential`, the OS's manager) or one whose script is no teamrig entry (the kit
 * launcher `teamrig.mjs`, or the CLI's `dist/cli/main.js`).
 */
export function teamrigHelperScript(value: string): string | undefined {
  if (!TEAMRIG_LINE.test(value)) {
    return undefined;
  }
  const quoted = LAST_WORD.exec(value)?.[1];
  if (quoted === undefined) {
    return undefined;
  }
  const script = quoted.slice(1, -1).replaceAll(String.raw`'\''`, "'");
  const words = script.split(/[\\/]/u);
  const isLauncher = words.at(-1) === 'teamrig.mjs';
  const isCli = words.slice(-3).join('/') === 'dist/cli/main.js';
  return isLauncher || isCli ? script : undefined;
}

/** The scope teamrig's helper serves for the repository's origin, or why it serves none. */
async function scopeAt(mainDir: string, ports: HelperPorts): Promise<HelperScope | HelperSkip> {
  const origin = ports.git.originUrl(mainDir);
  if (origin === undefined) {
    return { skip: `${mainDir} has no origin remote git could read` };
  }
  return await ports.scopeOf(origin);
}

/** Writes the helper for `scope` in `request.mainDir`'s repository, after the checks on what it would run. */
function wireScope(request: HelperRequest, scope: HelperScope, git: HelperGit): HelperEnd {
  const { mainDir } = request;
  const problem = optionsProblem(request.execArgv) ?? programPlaceProblem(request, git.worktrees(mainDir));
  if (problem !== undefined) {
    return { kind: 'refused', why: problem };
  }
  const key = `credential.${scope.urlPrefix}`;
  const steps: readonly (readonly [string, readonly [string, ...string[]]])[] = [
    [`${key}.helper`, ['', helperLine(request)]],
    [`${key}.useHttpPath`, ['true']],
  ];
  for (const [name, values] of steps) {
    const set = git.setLocalConfig(mainDir, name, values);
    if (!set.ok) {
      return { kind: 'failed', why: `git config --local ${name} in ${mainDir}: ${set.reason}; undo it with git config --local --remove-section ${key} there` };
    }
  }
  // The config is shared, so the line says every worktree of the repository changes with it.
  return { kind: 'wired', line: `git in ${mainDir} now takes the key saved for ${scope.owner} for ${scope.urlPrefix}, through teamrig git-credential, in every worktree of the repository` };
}

/**
 * Why the helper may not carry node's launch options, or undefined when each is on `teamrig exec`'s list of options
 * that load no code. The line is saved in the repository's config and runs at every later fetch and push with the key
 * in hand, so an option that loads code (`--import`, `--require`, `--inspect`, a relative path git's folder resolves)
 * would run beside it each time.
 */
function optionsProblem(execArgv: readonly string[]): string | undefined {
  const foreign = foreignNodeOptions(execArgv, undefined);
  if (foreign.length === 0) {
    return undefined;
  }
  return `node runs with ${foreign.map(({ option }) => option).join(', ')}, which the helper line would run at every git fetch and push: run teamrig without them`;
}

/** Why the helper may not run the program or script it would name, or undefined when both are absolute and outside every worktree. */
function programPlaceProblem(request: HelperRequest, worktrees: readonly { readonly path: string }[] | undefined): string | undefined {
  if (worktrees === undefined) {
    return `git could not list the worktrees of ${request.mainDir}, so teamrig cannot tell whether it runs from inside one`;
  }
  for (const program of [request.node, request.script]) {
    if (!isAbsolute(program)) {
      return `${program} is no absolute path, so git would look for it where it runs`;
    }
    const inside = worktrees.find((worktree) => isAtOrBelow(program, worktree.path, request.platform));
    if (inside !== undefined) {
      return `${program} is inside the worktree ${inside.path}, where a branch could change it: run the installed teamrig`;
    }
  }
  return undefined;
}
