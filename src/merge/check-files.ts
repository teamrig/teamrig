import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { LOCKFILE, MANIFEST_FILE, parseManifest, scriptsOf } from './manifest.ts';

/**
 * Which files of a change belong to a check that weighs it (`reviewCheck`, `dependencyCheck`): a check runs in the
 * branch's checkout, so a change to the check's own files waits for a reviewer instead of the check's word. Read from
 * the check's argv: the files it names, the rest of their folder (a script's imports usually sit beside it), and, where
 * it runs a package script, the files that script names and the script itself. Imports outside that folder are not
 * followed: a team lists those in `pushGuard.reviewPaths`.
 */

/** A package.json's text before or after the change; undefined when that side has none. */
export type ManifestText = (end: 'before' | 'after', path: string) => string | undefined;

/** Programs that run the scripts of a package.json, by the name they are started with. */
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Node's own flag that runs a package script. */
const NODE_RUN_FLAG = '--run';
/** npm's short names of the `test` script. */
const SCRIPT_ALIASES: ReadonlyMap<string, string> = new Map([['t', 'test'], ['tst', 'test']]);
/** What separates the words of a command line or of a `--flag=path` item. */
const WORD_BREAK = /[\s"'`;&|<>()=,]+/;
/** Package files a check is told to read: what it weighs, not what it runs. */
const WEIGHED_FILES: ReadonlySet<string> = new Set([MANIFEST_FILE, LOCKFILE]);

/** An argv item or a script's command as the words that may name a file or a script: itself whole, then its parts. */
function wordsOf(text: string): readonly string[] {
  return [text, ...text.split(WORD_BREAK)].filter((word) => word !== '');
}

function runsPackageScripts(words: readonly string[]): boolean {
  return words.some((word) => word === NODE_RUN_FLAG || PACKAGE_RUNNERS.has(posix.basename(word.replace(/\\/g, '/')).toLowerCase().replace(/\.(cmd|exe|ps1)$/, '')));
}

/** The scripts of a package.json that `words` name, each with its pre and post script and the scripts those name in turn. */
function reachedScripts(words: readonly string[], scripts: Readonly<Record<string, unknown>>): ReadonlyMap<string, string> {
  const reached = new Map<string, string>();
  const queue = [...words];
  for (let word = queue.shift(); word !== undefined; word = queue.shift()) {
    const name = SCRIPT_ALIASES.get(word) ?? word;
    for (const script of [`pre${name}`, name, `post${name}`]) {
      const command = scripts[script];
      if (typeof command === 'string' && !reached.has(script)) {
        reached.set(script, command);
        queue.push(...wordsOf(command));
      }
    }
  }
  return reached;
}

/** Whether the changed package.json at `path` alters what a check of these words runs: a script it reaches, or the `imports` map its modules resolve through. */
function altersCheck(words: readonly string[], runner: boolean, path: string, textOf: ManifestText): boolean {
  const before = textOf('before', path);
  const after = textOf('after', path);
  if (before === undefined && after === undefined) {
    return true;
  }
  const [old, next] = [parseManifest(before ?? '{}'), parseManifest(after ?? '{}')];
  if (old === undefined || next === undefined) {
    return true;
  }
  const scripts = (manifest: typeof old): ReadonlyMap<string, string> => (runner ? reachedScripts(words, scriptsOf(manifest)) : new Map());
  return !isDeepStrictEqual(old['imports'], next['imports']) || !isDeepStrictEqual(scripts(old), scripts(next));
}

/** The repo path a word names, in lower case; undefined for a flag, a path outside the checkout and a package file the check weighs. */
function repoPathOf(word: string): string | undefined {
  const path = posix.normalize(word.replace(/\\/g, '/')).replace(/\/+$/, '').toLowerCase();
  const outside = path === '' || path === '.' || path === '..' || path.startsWith('../') || path.startsWith('/') || /^[a-z]:/.test(path);
  return outside || path.startsWith('-') || WEIGHED_FILES.has(posix.basename(path)) ? undefined : path;
}

/**
 * Whether `changed` belongs to the program at `named`: any file of its folder, or a submodule or link the program lies
 * under, which git names by its own path alone. For a program at the repo root (whose folder is the whole repository):
 * the file itself, with an extension, or the index file of the folder it names.
 */
function belongsTo(named: string, changed: string): boolean {
  const folder = posix.dirname(named);
  if (folder !== '.') {
    return changed.startsWith(`${folder}/`) || named.startsWith(`${changed}/`);
  }
  const [name, parent] = [posix.basename(changed), posix.dirname(changed)];
  return changed === named || (parent === '.' && name.startsWith(`${named}.`)) || (parent === named && name.startsWith('index.'));
}

/** The `changed` paths that belong to the check `argv` runs, in their order (see the module comment). Case is ignored, as a review path's is. */
export function checkOwnFiles(argv: readonly string[], changed: readonly string[], textOf: ManifestText): readonly string[] {
  const words = argv.flatMap(wordsOf);
  const runner = runsPackageScripts(words);
  const root = runner ? parseManifest(textOf('before', MANIFEST_FILE) ?? '{}') : undefined;
  const commands = root === undefined ? [] : [...reachedScripts(words, scriptsOf(root)).values()];
  const named = [...new Set([...words, ...commands.flatMap(wordsOf)].map(repoPathOf))].filter((path) => path !== undefined);
  return changed.filter((path) => {
    const lower = path.replace(/\\/g, '/').toLowerCase();
    return named.some((program) => belongsTo(program, lower)) || (posix.basename(lower) === MANIFEST_FILE && altersCheck(words, runner, path, textOf));
  });
}
