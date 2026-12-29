import { FILE_PATH } from '../package-guard/runners.ts';
import { NPM_INSTALLS } from '../package-guard/installs.ts';
import type { Registry } from './flags.ts';
import { pageLines } from './visible-code.ts';

/**
 * The packages and repositories the install commands in outside text name. The text is prose with commands in it, not
 * a shell line, so it is read by words: a program, its subcommand, then names. A command is read wherever it stands,
 * and a false find costs a look, while a missed one is an offer nobody flags.
 */

/**
 * What an install command names: a package of a registry, a repository as `owner/name` with the host prefix written
 * before it (`''` for none), or a link as it was written, for the reader of links to judge.
 */
export type InstallName =
  | { readonly kind: 'package'; readonly registry: Registry; readonly name: string }
  | { readonly kind: 'repository'; readonly prefix: string; readonly name: string }
  | { readonly kind: 'link'; readonly written: string };

/** One way a program installs or fetches: its subcommand words, and which of the words after them are names. */
interface InstallForm {
  readonly sub: readonly string[];
  readonly registry: Registry;
  /**
   * `first`: the words after the first name are the fetched program's own arguments. `options`: the words are a
   * program to run and its arguments, so only an option names a package; the program itself may be a link.
   */
  readonly names: 'each' | 'first' | 'options';
  /** Set for `npm create x`, which fetches the package `create-x`. */
  readonly creates?: true;
}

function forms(registry: Registry, names: InstallForm['names'], ...subs: readonly string[]): readonly InstallForm[] {
  return subs.map((sub) => ({ sub: sub === '' ? [] : sub.split(' '), registry, names }));
}

function creators(...subs: readonly string[]): readonly InstallForm[] {
  return subs.map((sub) => ({ sub: [sub], registry: 'npm', names: 'first', creates: true }));
}

const PLUGIN_FORMS = forms('plugin', 'each', 'install', 'add', 'marketplace add');
const PIP_FORMS = forms('pypi', 'each', 'install', 'download');

/** Each program by name, with the forms that fetch what they name. */
const PROGRAMS: ReadonlyMap<string, readonly InstallForm[]> = new Map([
  ['npm', [...forms('npm', 'each', ...NPM_INSTALLS), ...forms('npm', 'first', 'exec', 'x'), ...creators('create', 'init', 'innit')]],
  ['npx', forms('npm', 'first', '')],
  ['pnpm', [...forms('npm', 'each', 'add', 'install', 'i'), ...forms('npm', 'first', 'dlx'), ...creators('create')]],
  ['pnpx', forms('npm', 'first', '')],
  ['yarn', [...forms('npm', 'each', 'add', 'global add'), ...forms('npm', 'first', 'dlx'), ...creators('create')]],
  ['bun', [...forms('npm', 'each', 'add', 'a', 'install', 'i'), ...forms('npm', 'first', 'x'), ...creators('create')]],
  ['bunx', forms('npm', 'first', '')],
  ['pip', PIP_FORMS],
  ['pip3', PIP_FORMS],
  ['pipx', [...forms('pypi', 'each', 'install'), ...forms('pypi', 'first', 'run')]],
  ['uv', [...forms('pypi', 'each', 'add', 'tool install'), ...forms('pypi', 'first', 'tool run'), ...forms('pypi', 'options', 'run')]],
  ['uvx', forms('pypi', 'first', '')],
  ['cargo', forms('crates', 'each', 'add', 'install', 'binstall')],
  ['go', [...forms('go', 'each', 'get', 'install'), ...forms('go', 'first', 'run')]],
  ['gem', forms('rubygems', 'each', 'install')],
  ['bundle', forms('rubygems', 'each', 'add')],
  ['brew', forms('homebrew', 'each', 'install', 'tap')],
  ['docker', forms('docker', 'first', 'run', 'pull')],
  ['podman', forms('docker', 'first', 'run', 'pull')],
  ['plugin', PLUGIN_FORMS],
  ['plugins', PLUGIN_FORMS],
  ['extension', PLUGIN_FORMS],
  ['extensions', PLUGIN_FORMS],
  ['skill', PLUGIN_FORMS],
  ['skills', PLUGIN_FORMS],
]);

/** Options that name a package themselves: `npx -p x tool`, `uvx --from x tool`, `uv run --with x`. */
const PACKAGE_OPTIONS: ReadonlySet<string> = new Set(['-p', '--package', '--from', '--with']);
/** Options whose value is no package, so the word after one is skipped. */
const VALUED_OPTIONS: ReadonlySet<string> = new Set([
  ...['--registry', '--prefix', '--tag', '--omit', '--include', '--filter', '--workspace', '-w', '--dir', '--cwd', '-C', '--cache', '--userconfig'],
  ...['-r', '--requirement', '-c', '--constraint', '--index-url', '--extra-index-url', '--find-links', '--target', '-t', '--python'],
  ...['--git', '--branch', '--rev', '--version', '--features', '--path', '--root', '--source'],
  ...['-e', '--env', '--env-file', '-v', '--volume', '--mount', '--name', '--network', '--entrypoint', '--platform', '-u', '--user', '--scope'],
]);

/**
 * Words that go on with the sentence after a command (`npm install fails on Windows`), so a command in prose ends at
 * one. In a code block and in inline code nothing ends it: a package may bear such a name.
 */
const SENTENCE_WORDS: ReadonlySet<string> = new Set([
  ...['a', 'an', 'the', 'this', 'that', 'these', 'it', 'its', 'your', 'my', 'our', 'their', 'any', 'all', 'some', 'each', 'every', 'no', 'not'],
  ...['and', 'or', 'but', 'so', 'then', 'if', 'when', 'while', 'because', 'as', 'than', 'which', 'where', 'what', 'how', 'also', 'again', 'first', 'once', 'twice', 'now'],
  ...['in', 'on', 'at', 'to', 'of', 'for', 'from', 'with', 'without', 'by', 'via', 'into', 'under', 'over', 'inside', 'after', 'before', 'during', 'through', 'using', 'instead'],
  ...['is', 'are', 'was', 'were', 'be', 'does', 'did', 'do', 'has', 'had', 'have', 'can', 'cannot', 'could', 'will', 'would', 'should', 'may', 'might', 'must', 'just', 'still', 'never', 'always', 'only'],
  ...['fails', 'failed', 'failing', 'works', 'worked', 'hangs', 'hung', 'breaks', 'broke', 'crashes', 'crashed', 'errors', 'error', 'exits', 'exited', 'runs', 'ran', 'takes', 'took', 'gives', 'gave', 'prints', 'says', 'throws', 'needs'],
  ...['command', 'commands', 'step', 'steps', 'process', 'script', 'scripts', 'package', 'packages', 'dependencies'],
]);

/** How many words after a program are read, so a line that repeats a program costs no more than its length. */
const COMMAND_WORDS = 60;

/** What ends one command and starts another. */
const COMMAND_END = /&&|\|\|?|;|\s&(?=\s|$)|\s#\s/u;
/** Inline code: a run of backticks, its text, the same run. */
const INLINE_CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gu;
/** How much of a line's end is looked at for the pipe that carries it on. */
const PIPE_END_WIDTH = 20;
/** A word that names a package on this machine, by its scheme. */
const LOCAL_SCHEME = /^(?:file|link|workspace|portal):/iu;
/** A word that is a link, or a repository as `git@host:owner/name`. */
const LINKED = /:[\\/]{2}|^[\w.-]+@(?:[\w-]+\.)+[a-z]{2,}:/iu;
/** A word that names a file, by its suffix. */
const FILE_SUFFIX = /\.(?:tgz|tar|gz|zip|whl|gem|txt|toml|json|lock|ya?ml)$/iu;

/** A stretch of text to read for commands, and whether it is code, where every word counts. */
interface Stretch {
  readonly text: string;
  readonly code: boolean;
}

/** A line without the mark that joins it to the next one, undefined when it ends there. */
function openEnd({ text, code }: Stretch): string | undefined {
  if (text.endsWith('\\')) {
    return text.slice(0, -1);
  }
  return code && /\|\s*$/u.test(text.slice(-PIPE_END_WIDTH)) ? text : undefined;
}

/**
 * The lines of `text`, a line that ends in a backslash joined to the next one of its kind, as a shell joins them; in
 * code one that ends in a pipe too (in prose that is a table's row).
 */
export function joinedLines(text: string): readonly Stretch[] {
  const joined: Stretch[] = [];
  for (const line of pageLines(text)) {
    const last = joined.at(-1);
    const open = last === undefined || last.code !== line.code ? undefined : openEnd(last);
    if (open !== undefined) {
      joined[joined.length - 1] = { text: `${open} ${line.text}`, code: line.code };
    } else {
      joined.push(line);
    }
  }
  return joined;
}

/** A line of prose as its inline code and the text around it. */
function stretchesOf(line: Stretch): readonly Stretch[] {
  if (line.code) {
    return [line];
  }
  const found: Stretch[] = [];
  let from = 0;
  for (const match of line.text.matchAll(INLINE_CODE)) {
    found.push({ text: line.text.slice(from, match.index), code: false }, { text: match[2] ?? '', code: true });
    from = match.index + match[0].length;
  }
  return [...found, { text: line.text.slice(from), code: false }];
}

/** The marks that end a word, matched from the first of a run only, so a long run costs no more than its length. */
const WORD_END = /(?<!["'`)\]*.,;:!?])["'`)\]*.,;:!?]+$/u;

/** A word without the quotes and brackets around it and the punctuation after it. */
function bareWord(word: string): string {
  return word.replace(/^["'`([*]+/u, '').replace(WORD_END, '');
}

/** A program as the table names it: `npm` for `C:\nodejs\npm.cmd`, `plugin` for `/plugin`. */
export function programOf(word: string): string {
  return bareWord(word).replace(/^.*[\\/]/u, '').replace(/\.(?:exe|cmd|ps1)$/iu, '').toLowerCase();
}

/** The words after a program: the ones that are no option, the packages its options name, and the links they hold. */
interface CommandWords {
  readonly plain: readonly string[];
  readonly packages: readonly string[];
  readonly links: readonly string[];
}

function commandWords(words: readonly string[]): CommandWords {
  const plain: string[] = [];
  const packages: string[] = [];
  const links: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (/^\d?[<>]/u.test(word)) {
      break;
    }
    const [option = '', value] = word.split('=', 2);
    if (!word.startsWith('-')) {
      plain.push(word);
      continue;
    }
    const takesNext = value === undefined && (PACKAGE_OPTIONS.has(option) || VALUED_OPTIONS.has(option));
    const held = value ?? (takesNext ? (words[index + 1] ?? '') : '');
    index += takesNext ? 1 : 0;
    if (PACKAGE_OPTIONS.has(option)) {
      packages.push(held);
    } else if (LINKED.test(held)) {
      links.push(held);
    }
  }
  return { plain, packages, links };
}

/** The words of prose up to where the sentence goes on: a word of its own, or the punctuation that ends a name. */
function untilSentence(words: readonly string[]): readonly string[] {
  const names: string[] = [];
  for (const word of words) {
    if (SENTENCE_WORDS.has(bareWord(word).toLowerCase())) {
      break;
    }
    names.push(word);
    if (/[.,;:!?)]$/u.test(word)) {
      break;
    }
  }
  return names;
}

const NPM_NAME = /^(@[\w.~-]+\/[\w.~-]+|[\w.~-]+)(?:@.*)?$/u;
/** `owner/name`, a host's prefix before it or a branch after it. */
const REPOSITORY_NAME = /^(?:([a-z]+):)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[#@].*)?$/iu;
/** A Go module path: its first part is a host name. */
const GO_NAME = /^([\w-]+(?:\.[\w-]+)+(?:\/[\w.~-]+)+)(?:@.*)?$/u;
const PLAIN_NAME = /^([\w.-]+(?:\/[\w.-]+)*)/u;

/** `create-x` for `x`, `@scope/create-x` for `@scope/x` and `@scope/create` for `@scope`, as the package managers read them. */
function createdName(name: string): string {
  const [scope = '', rest] = name.split('/', 2);
  if (!name.startsWith('@')) {
    return `create-${name}`;
  }
  return rest === undefined ? `${scope}/create` : `${scope}/create-${rest}`;
}

function npmName(word: string, creates: boolean): InstallName | undefined {
  const spec = word.replace(/^.*@npm:|^npm:/iu, '');
  const name = creates && /^@[\w.~-]+$/u.test(spec) ? spec : NPM_NAME.exec(spec)?.[1];
  if (name !== undefined) {
    return { kind: 'package', registry: 'npm', name: (creates ? createdName(name) : name).toLowerCase() };
  }
  return repositoryName(spec);
}

function repositoryName(word: string): InstallName | undefined {
  const [, prefix = '', name] = REPOSITORY_NAME.exec(word) ?? [];
  return name === undefined ? undefined : { kind: 'repository', prefix: prefix.toLowerCase(), name: name.toLowerCase() };
}

/** A package's name as its registry compares it: PyPI reads `Foo_Bar`, `foo.bar` and `foo-bar` as one name. */
export function registryName(registry: Registry, name: string): string {
  const lower = name.toLowerCase();
  return registry === 'pypi' ? lower.replace(/[-_.]+/gu, '-') : lower;
}

/** What a word names for `form`, or undefined for a local file or a word that is no name. */
function nameOf(word: string, { registry, creates }: InstallForm): InstallName | undefined {
  const bare = bareWord(word);
  if (!/[a-z]/iu.test(bare) || FILE_PATH.test(bare) || LOCAL_SCHEME.test(bare)) {
    return undefined;
  }
  if (LINKED.test(bare)) {
    return { kind: 'link', written: bare };
  }
  if (FILE_SUFFIX.test(bare)) {
    return undefined;
  }
  if (registry === 'npm') {
    return npmName(bare, creates === true);
  }
  if (registry === 'plugin' && bare.includes('/')) {
    return repositoryName(bare);
  }
  const name = (registry === 'go' ? GO_NAME : PLAIN_NAME).exec(bare)?.[1];
  return name === undefined ? undefined : { kind: 'package', registry, name: registryName(registry, name) };
}

/** The words of a command that are names, by its form; with its package named by an option, the first word is a program of that package. */
function namedWords(words: readonly string[], names: InstallForm['names'], optionNamed: boolean): readonly string[] {
  switch (names) {
    case 'each':
      return words;
    case 'first':
      return optionNamed ? [] : words.slice(0, 1);
    case 'options':
      return words.slice(0, 1).filter((word) => LINKED.test(word));
  }
}

/** The names of the command that `words` hold after a program's own word. */
function namesAfter(words: readonly string[], programForms: readonly InstallForm[], code: boolean): readonly InstallName[] {
  const { plain, packages: optionPackages, links: optionLinks } = commandWords(words);
  const form = programForms.find(({ sub }) => sub.every((word, index) => bareWord(plain[index] ?? '').toLowerCase() === word));
  if (form === undefined) {
    return [];
  }
  const rest = plain.slice(form.sub.length);
  const named = code ? rest : untilSentence(rest);
  // docker's `-p` names a port, and a link in its options is a setting of the container.
  const [packages, links] = form.registry === 'docker' ? [[], []] : [optionPackages, optionLinks];
  return [...packages, ...links, ...namedWords(named, form.names, packages.length > 0)].map((word) => nameOf(word, form)).filter((name) => name !== undefined);
}

/** Every package, repository and link an install command in `text` names, in order, a repeated one again. */
export function installNamesIn(text: string): readonly InstallName[] {
  return joinedLines(text)
    .flatMap(stretchesOf)
    .flatMap(({ text: stretch, code }) =>
      stretch.split(COMMAND_END).flatMap((command) => {
        const words = command.split(/\s+/u).filter((word) => word !== '');
        return words.flatMap((word, index) => {
          const programForms = PROGRAMS.get(programOf(word));
          return programForms === undefined ? [] : namesAfter(words.slice(index + 1, index + 1 + COMMAND_WORDS), programForms, code);
        });
      }),
    );
}
