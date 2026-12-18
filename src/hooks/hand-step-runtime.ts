import { runsOf, type ProgramRun } from '../package-guard/programs.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import type { ShellStepKind } from '../register/hand-step.ts';
import { stepScriptsOf } from './hand-step-login.ts';

/**
 * The hand step files that upgrade the Node runtime the kit runs on in place (T7364, core rule 11). An in-place
 * install (the Windows MSI, a macOS pkg, a package manager) replaces the node binary every session's hooks and every
 * queued step run from, and the installer ends them all: on 12-18 one Node upgrade stopped every session and detached
 * run on the host, and neither the card nor the script had said so. So `audit --file` refuses such a file unless it
 * states first that every session stops and asks the human to go on: a line naming the stop, and in a script a prompt
 * (`Read-Host`, `read`, `choice`) before the first install call. It reads the file's own words as the login check
 * does (`runsOf`), a check against mistakes beside the reviewer's read.
 */

/** One in-place install call on Node a hand step file makes, as its words read: `msiexec /i node-v24.24.0-x64.msi`. */
export interface RuntimeInstall {
  /** The call's words, joined by spaces as the file writes them. */
  readonly words: string;
}

/** What a package manager's install verbs are, and which of them upgrade everything when given no package. */
interface Installer {
  /** The first word after the program that installs; `any` for an installer whose every run installs (msiexec, installer). */
  readonly verbs: ReadonlySet<string> | 'any';
  /** The verbs that upgrade every installed package, Node too, when no package is named (`apt-get upgrade`). */
  readonly upgradeAll: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/** The installers of each OS by program name: Windows, macOS, then the Linux package managers. */
const INSTALLERS: ReadonlyMap<string, Installer> = new Map<string, Installer>([
  ['msiexec', { verbs: 'any', upgradeAll: NONE }],
  ['winget', { verbs: new Set(['install', 'upgrade', 'update']), upgradeAll: new Set(['upgrade', 'update']) }],
  ['choco', { verbs: new Set(['install', 'upgrade']), upgradeAll: NONE }],
  ['scoop', { verbs: new Set(['install', 'update']), upgradeAll: NONE }],
  ['installer', { verbs: 'any', upgradeAll: NONE }],
  ['brew', { verbs: new Set(['install', 'upgrade', 'reinstall']), upgradeAll: new Set(['upgrade']) }],
  ['port', { verbs: new Set(['install', 'upgrade']), upgradeAll: NONE }],
  ['apt', { verbs: new Set(['install', 'upgrade', 'full-upgrade', 'dist-upgrade']), upgradeAll: new Set(['upgrade', 'full-upgrade', 'dist-upgrade']) }],
  ['apt-get', { verbs: new Set(['install', 'upgrade', 'dist-upgrade']), upgradeAll: new Set(['upgrade', 'dist-upgrade']) }],
  ['dnf', { verbs: new Set(['install', 'upgrade', 'update', 'reinstall']), upgradeAll: new Set(['upgrade', 'update']) }],
  ['yum', { verbs: new Set(['install', 'upgrade', 'update', 'reinstall']), upgradeAll: new Set(['upgrade', 'update']) }],
  ['zypper', { verbs: new Set(['install', 'in', 'update', 'up', 'dist-upgrade', 'dup']), upgradeAll: new Set(['update', 'up', 'dist-upgrade', 'dup']) }],
  ['apk', { verbs: new Set(['add', 'upgrade']), upgradeAll: new Set(['upgrade']) }],
  ['snap', { verbs: new Set(['install', 'refresh']), upgradeAll: new Set(['refresh']) }],
]);

/** A package word naming Node: `node`, `nodejs`, MacPorts' `nodejs24`, `node@24`, `nodejs=24.24.0-1nodesource1`, `nodejs:24`. */
const NODE_PACKAGE = /^(?:node|nodejs)\d*(?:[@=:][\w.:~+-]*)?$/iu;
/** winget's and Chocolatey's ids for Node: `OpenJS.NodeJS`, `OpenJS.NodeJS.LTS`, `nodejs-lts`. */
const NODE_ID = /^(?:openjs\.nodejs(?:\.\w+)?|nodejs-lts|nodejs\.install)$/iu;
/** Node's own installer file, by path or URL: `node-v24.24.0-x64.msi`, `node-v24.24.0.pkg`. */
const NODE_INSTALLER_FILE = /(?:^|[\\/'"(,\s])node-v\d[^\\/'"\s]*\.(?:msi|pkg)\b/iu;
/** The words a package manager reads as "every package": `choco upgrade all`, `winget upgrade --all`, `scoop update *`. */
const EVERY_PACKAGE: ReadonlySet<string> = new Set(['all', '--all', '*']);

/** The prompts that wait for the human's answer before a script goes on. */
const PROMPTS: ReadonlySet<string> = new Set(['read-host', 'read', 'choice']);

/** A line that tells the human the sessions stop: it names both a stop and the sessions. */
const STOP_NOTICE = /^(?=[^\n]*\bstop)(?=[^\n]*\bsessions?\b)[^\n]*$/imu;

/** pacman installs with `-S` or `-U` and their combined short flags; `-Syu` with no package upgrades everything. */
const PACMAN_INSTALL = /^-[SU]\w*$/u;
const PACMAN_UPGRADE_ALL = /^-S\w*u\w*$/u;

/** True when `word` names Node or Node's installer file. */
function namesNode(word: ShellWord): boolean {
  return NODE_PACKAGE.test(word.text) || NODE_ID.test(word.text) || NODE_INSTALLER_FILE.test(word.text);
}

/** The words of a run that are no option: the packages, files or ids it names. */
function operandsOf(args: readonly ShellWord[]): readonly ShellWord[] {
  return args.filter((word) => !word.text.startsWith('-') && !word.text.startsWith('/'));
}

/**
 * True when `run` installs or upgrades Node in place: an installer program whose verb installs, naming Node, or an
 * upgrade of every package. msiexec and macOS's installer take the package file, often from a variable (`/i $msi`), so
 * they count when the script names Node's installer file anywhere.
 */
function installsNode(run: ProgramRun, script: string): boolean {
  if (run.name === 'pacman') {
    const flag = run.args.find((word) => PACMAN_INSTALL.test(word.text));
    const packages = operandsOf(run.args);
    return flag !== undefined && (packages.some(namesNode) || (PACMAN_UPGRADE_ALL.test(flag.text) && packages.length === 0));
  }
  const installer = INSTALLERS.get(run.name);
  if (installer === undefined) {
    return false;
  }
  if (installer.verbs === 'any') {
    return run.args.some(namesNode) || NODE_INSTALLER_FILE.test(script);
  }
  const [verb, ...packages] = operandsOf(run.args);
  if (verb === undefined || !installer.verbs.has(verb.text.toLowerCase())) {
    return false;
  }
  const everything =
    run.args.some((word) => EVERY_PACKAGE.has(word.text.toLowerCase())) || (installer.upgradeAll.has(verb.text.toLowerCase()) && packages.length === 0);
  return everything || run.args.some(namesNode);
}

/** The text of each word, joined by spaces. */
function wordsText(run: ProgramRun): string {
  return [run.program, ...run.args].map((word) => word.text).join(' ');
}

/** What the audit found in one hand step file: its in-place Node installs, and those with no prompt before them. */
export interface RuntimeScan {
  readonly installs: readonly RuntimeInstall[];
  /** The installs a script makes before any prompt to the human; a `.md` the human follows by hand has none. */
  readonly unasked: readonly RuntimeInstall[];
  /** True when a line of the file tells the human the sessions stop. */
  readonly notice: boolean;
}

/** The in-place Node installs the hand step file of `kind` with `text` makes, once each, in file order. */
export function runtimeScanOf(text: string, kind: ShellStepKind, home: string): RuntimeScan {
  const seen = new Set<string>();
  const installs: RuntimeInstall[] = [];
  const unasked: RuntimeInstall[] = [];
  for (const { script, dialects } of stepScriptsOf(text, kind)) {
    for (const dialect of dialects) {
      let asked = kind === '.md';
      for (const run of runsOf(script, { cwd: undefined, home, dialect }).programs) {
        if (PROMPTS.has(run.name)) {
          asked = true;
        } else if (installsNode(run, script)) {
          const words = wordsText(run);
          if (!seen.has(words)) {
            seen.add(words);
            installs.push({ words });
            if (!asked) {
              unasked.push({ words });
            }
          }
        }
      }
    }
  }
  return { installs, unasked, notice: STOP_NOTICE.test(text) };
}

/**
 * Why `audit --file` refuses the hand step file at `path` for an in-place Node upgrade with no stop notice or no
 * prompt before it, naming each install and what is missing; undefined when it makes none, or says and asks first.
 */
export function runtimeInstallProblem(path: string, scan: RuntimeScan): string | undefined {
  const missing = [
    ...(scan.notice ? [] : ['a line telling the human that every session stops']),
    ...(scan.unasked.length === 0 ? [] : [`a prompt (Read-Host, read, choice) before ${scan.unasked.map((call) => call.words).join('; ')}`]),
  ];
  if (scan.installs.length === 0 || missing.length === 0) {
    return undefined;
  }
  return (
    `${path} upgrades Node in place: ${scan.installs.map((call) => call.words).join('; ')}. The install replaces the node ` +
    'binary every session, hook and queued step runs from, so all of them stop. A runtime upgrade hand step says so ' +
    'first, lists what runs, and asks the human to go on before the change; the session restores and re-queues after ' +
    `(skill hand-step, Runtime upgrade). Missing: ${missing.join('; ')}`
  );
}
