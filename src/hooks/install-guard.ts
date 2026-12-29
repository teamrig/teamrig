import type { EditCall, FileRoutes, HookEvent, HookReply, ShellCall } from '../ports/host/index.ts';
import { launch, programName, type Launch, type ScriptLaunch } from '../push-guard/launchers.ts';
import { Location } from '../push-guard/location.ts';
import { pipesOn, printedText, redirectsInput, stdinUse } from '../push-guard/stdin.ts';
import { parseShell, type ShellCommand, type ShellDialect, type ShellWord } from '../push-guard/tokenizer.ts';
import { MAX_POSSIBLE_READINGS, resolvePossibleVariables } from '../push-guard/possible-values.ts';
import { nativePathOf } from './path-spelling.ts';
import { refusal } from './permission.ts';
import {
  escaped,
  folderKeySource,
  folderKeysOf,
  keyOf,
  openedPathOf,
  pathsOf,
  realKeyOf,
  segmentPattern,
  shortExtensionOf,
  suffixPattern,
  temporaryCopyPattern,
  unheldAliasOf,
  type PlaceKeyEnv,
} from './place-keys.ts';
import { readRouteOf } from './read-route.ts';
import { recordWordsOfLine } from './record-prose.ts';
import { ANY, isPattern, ONE, REST, segmentRegExp, wordPathOf } from './shell-word-path.ts';
import { isLoneTeamrigView } from './teamrig-view-line.ts';

/**
 * The install guard (T5278 C1, security verdict T5292): every session's guards run from teamrig's own install (the
 * kit's versions, the `current` pointer, its bin and records) and a host starts them from its hook files (Codex CLI's
 * hooks.json and config.toml). A session that rewrites either turns every guard off for the whole team, so the guard
 * refuses a session's own write of a guarded place: a file tool whose path reaches one by any spelling (an 8.3 short
 * name, trailing dots, a Git Bash drive, a link), and a shell line naming one at all, since a shell line's writes cannot
 * be told from its reads (`teamrig view` and the host's file read tool stay open). The place's other entries (the
 * kit's `teams/`) stay open. Like the pass-record guard it reads only the call: a script the session writes and starts
 * still reaches the files, as sessions and the owner share one account (stopgap T791).
 */

/** A folder whose named entries only teamrig writes. */
export interface GuardedPlace {
  /** The folder, absolute. */
  readonly folder: string;
  /** The names in it the guard keeps, each with all it holds. */
  readonly entries: readonly string[];
  /**
   * The ends of names in it the guard keeps as well, each a constant of the host's adapter, never read from the host's
   * config: every one segment directly in the folder that ends so, such as Codex CLI's `<name>.config.toml` profiles
   * (T5542). None when left out.
   */
  readonly suffixes?: readonly string[];
  /**
   * True when the guard keeps the temporary copy a write of an entry makes beside it as the entry itself. False when
   * left out.
   */
  readonly copies?: boolean;
  /**
   * True when the guard keeps every name in the folder, whatever it holds now or later, in place of `entries`: a plugin
   * folder a launch loads (`pluginDirs`), whose hooks run in every session. False when left out.
   */
  readonly whole?: boolean;
  /** What the place is, for the reason: `the teamrig install`. */
  readonly what: string;
  /** What writes it instead, for the reason: `` `teamrig setup hooks` ``. */
  readonly writer: string;
  /** Why the guard keeps it, for the reason, after "is": what every session's guards run from when left out. */
  readonly why?: string;
  /** True for a place whose content is a secret, so the reason names no way to read it. False when left out. */
  readonly secret?: boolean;
}

/** The install guard's environment; its `cwd` is the folder the call runs in when the event names none. */
export interface InstallGuardEnv extends PlaceKeyEnv {
  readonly home: string;
  /** The environment the call's shell starts with: a variable that holds a guarded folder spells it too. */
  readonly variables: Readonly<Record<string, string | undefined>>;
  readonly places: readonly GuardedPlace[];
  /** The host's file read and search tools, which a refusal names; undefined on a host that reads files through its shell. */
  readonly fileRoutes: FileRoutes | undefined;
}

/** True when the key is the folder's or under it. */
function isWithin(key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`);
}

/** Any one segment, for a place the guard keeps whole. */
const ANY_SEGMENT = '[^\\\\/]+';

/** The entries whose temporary copies the guard keeps as well: a place's own, or none. */
function copiedEntries(place: GuardedPlace): readonly string[] {
  return place.copies === true ? place.entries : [];
}

/** The patterns of a place's guarded names: any one for a whole place, else each entry, each copy of one, each name end. */
function namePatterns(place: GuardedPlace): readonly string[] {
  return place.whole === true
    ? [ANY_SEGMENT]
    : [...place.entries.map(segmentPattern), ...copiedEntries(place).map(temporaryCopyPattern), ...(place.suffixes ?? []).map(suffixPattern)];
}

/** The pattern of a place's entries and name ends, each a whole segment, with what follows it. */
function entriesPattern(place: GuardedPlace): string {
  return `(?:${namePatterns(place).join('|')})`;
}

/** A segment ends at a separator, a character a name cannot hold, or the end. */
const SEGMENT_END = '(?=[\\\\/]|[^\\w.~-]|$)';

/** A place's entry on a compare key, anchored to the folder's key: `c:/u/.teamrig/current`. */
function entryKeyPattern(folderKey: string, place: GuardedPlace): RegExp {
  return new RegExp(`^${folderKeySource(folderKey)}/+${entriesPattern(place)}(?:/|$)`, 'i');
}

/**
 * The guarded folder itself on a compare key (T5364 R1): one line that removes or moves it takes every entry at
 * once, the hook files the hosts start their guards from among them.
 */
function folderKeyPattern(folderKey: string): RegExp {
  return new RegExp(`^${folderKeySource(folderKey)}/*$`, 'i');
}

/** What finding a path's guarded place needs: how paths compare, and the places. */
export type PlacesEnv = PlaceKeyEnv & Pick<InstallGuardEnv, 'places'>;

/** The guarded place a compare key is in, or is the folder of, or undefined. */
async function placeOfKeys(keys: readonly string[], env: PlacesEnv): Promise<GuardedPlace | undefined> {
  for (const place of env.places) {
    const patterns = (await folderKeysOf(place.folder, env)).flatMap((folder) => [entryKeyPattern(folder, place), folderKeyPattern(folder)]);
    if (keys.some((key) => patterns.some((pattern) => pattern.test(key)))) {
      return place;
    }
  }
  return undefined;
}

/**
 * The guarded place an absolute path is in, or is the folder of, by the path as given and links not followed: a reader
 * that must not follow a link out of a place hands it the real path.
 */
export function placeOfPath(absolute: string, env: PlacesEnv): Promise<GuardedPlace | undefined> {
  return placeOfKeys([keyOf(absolute, env)], env);
}

/** True when a segment of the path is a place's folder name or entry, by name or short name. */
function namesPlacePart(path: string, place: GuardedPlace, platform: NodeJS.Platform): boolean {
  // A whole place's entries are any name, which says nothing of a path: its folder's name alone marks it.
  const names = [segmentPattern(pathsOf(platform).basename(place.folder)), ...(place.whole === true ? [] : namePatterns(place))];
  const pattern = new RegExp(`^(?:${names.join('|')})$`, 'i');
  return path.split(/[\\/]+/).some((segment) => pattern.test(segment.split(':')[0] ?? ''));
}

function reasonOf(reach: string, place: GuardedPlace, routes: FileRoutes | undefined): string {
  const read = place.secret === true ? 'It holds a secret, so no session reads it either' : `Read it with ${readRouteOf(routes)}`;
  return (
    `teamrig install guard: ${reach}. ${place.what} (${place.folder}) is ${place.why ?? "what every session's guards run from"}, ` +
    `so no session writes it: ${place.writer}. ${read}; do not retry this or route around it: the lead takes the change.`
  );
}

/** The refusal of a file tool's call when a file it writes is in a guarded place, else none. */
async function editReply(call: EditCall, cwd: string, env: InstallGuardEnv): Promise<HookReply | undefined> {
  for (const { path } of call.files) {
    if (path === undefined) {
      continue;
    }
    const alias = unheldAliasOf(path, env.platform);
    if (alias !== undefined) {
      const named = env.places.find((place) => namesPlacePart(path, place, env.platform));
      if (named !== undefined) {
        return refusal(reasonOf(`this ${call.name} names ${path} through ${alias}, a spelling the guard cannot hold to one file`, named, env.fileRoutes), [path]);
      }
      continue;
    }
    const absolute = pathsOf(env.platform).resolve(cwd, nativePathOf(openedPathOf(path, env.platform), env.platform));
    const real = await realKeyOf(absolute, env);
    const place = await placeOfKeys([keyOf(absolute, env), ...(real === undefined ? [] : [real])], env);
    if (place !== undefined) {
      return refusal(reasonOf(`this ${call.name} writes ${path}`, place, env.fileRoutes), [path]);
    }
  }
  return undefined;
}

/** The ways a shell line spells a guarded folder, as patterns: its path, `~`, a variable that holds it, or from the cwd. */
function folderSpellings(folderKey: string, cwd: string, env: InstallGuardEnv): readonly string[] {
  const segments = folderKey.split('/');
  const tail = (from: number): string => segments.slice(from).map((segment) => `[\\\\/]+${segmentPattern(segment)}`).join('');
  const [head = ''] = segments;
  const drive = /^([a-z]):$/i.exec(head);
  const spellings = [`${drive === null ? escaped(head) : `(?:${escaped(head)}|/${drive[1] ?? ''})`}${tail(1)}`];
  const below = (ancestor: string): number | undefined =>
    isWithin(folderKey, ancestor) ? (ancestor === '' ? 1 : ancestor.split('/').length) : undefined;
  const home = below(keyOf(env.home, env));
  if (home !== undefined) {
    spellings.push(`~${tail(home)}`);
  }
  const delimiter = pathsOf(env.platform).delimiter;
  for (const [name, value] of Object.entries(env.variables)) {
    if (value === undefined || value === '' || value.includes(delimiter) || !pathsOf(env.platform).isAbsolute(nativePathOf(value, env.platform))) {
      continue;
    }
    const from = below(keyOf(value, env));
    if (from !== undefined) {
      const word = escaped(name);
      spellings.push(`(?:\\$${word}|\\$\\{${word}\\}|%${word}%|\\$env:${word})${tail(from)}`);
    }
  }
  const here = below(keyOf(cwd, env));
  if (here !== undefined && here < segments.length) {
    spellings.push(`(?<![\\w.~$%:\\\\/-])(?:\\.[\\\\/]+)?${segments.slice(here).map(segmentPattern).join('[\\\\/]+')}`);
  }
  return spellings;
}

/** Each text the call's shell may run: its readings, or the line as written when it has none. */
function readingsOf(call: ShellCall): readonly string[] {
  return call.readings.length === 0 && call.command !== undefined ? [call.command] : call.readings;
}

/** The words of a reading, redirection targets included, as the tokenizer reads them (quotes and escapes gone). */
function shellWordsOf(reading: string, call: ShellCall): readonly ShellWord[] {
  return parseShell(reading, call.dialect).commands.flatMap((command) => [
    ...command.words,
    ...command.redirections.flatMap((redirection) => (redirection.target === undefined ? [] : [redirection.target])),
  ]);
}

/** The static words of a reading, redirection targets included, each as the shell would hand it on. */
function wordsOf(reading: string, call: ShellCall): readonly string[] {
  return shellWordsOf(reading, call).map((word) => word.text);
}

/** True when a word's segment can be the target's: a pattern that matches it, or its name, short name or trailing dots. */
function segmentReaches(segment: string, target: string, flags: string): boolean {
  return isPattern(segment) ? segmentRegExp(segment, flags).test(target) : new RegExp(`^${segmentPattern(target)}$`, flags).test(segment);
}

/**
 * True when a segment pattern can name something ending in `end` (T5542 S2), read from its last character back: a
 * run of any characters (`*`, a substitution, a variable the environment lacks) can, a `?` or class takes any one
 * character, a plain one must be the end's. Trailing dots go first, as Windows drops them.
 */
function patternCanEnd(segment: string, end: string, flags: string): boolean {
  return marksCanSpell([...foldedBy(segment, flags).replace(/\.+$/, '')].reverse(), [...foldedBy(end, flags)].reverse());
}

function foldedBy(text: string, flags: string): string {
  return flags.includes('i') ? text.toLowerCase() : text;
}

/** True when what `marks`, a pattern's characters, can name holds `wanted` from its first character on. */
function marksCanSpell(marks: readonly string[], wanted: readonly string[]): boolean {
  for (const [index, character] of wanted.entries()) {
    const mark = marks[index];
    if (mark === undefined) {
      return false;
    }
    if (mark === ANY || mark === REST) {
      return true;
    }
    if (mark !== ONE && mark !== character) {
      return false;
    }
  }
  return true;
}

/**
 * True when a word's segment can be a temporary copy of the entry: a static one by the copy's pattern, a pattern one
 * when it can start as the entry's name and end as a copy does; when unsure, it can.
 */
function segmentIsCopy(segment: string, entry: string, flags: string): boolean {
  if (!isPattern(segment)) {
    return new RegExp(`^${temporaryCopyPattern(entry)}$`, flags).test(segment);
  }
  return marksCanSpell([...foldedBy(segment, flags)], [...foldedBy(`${entry}.`, flags)]) && patternCanEnd(segment, '.tmp', flags);
}

/**
 * True when a word's segment can be a name ending with `suffix`: a static one by the suffix's pattern, a pattern one
 * when it can end so, or end with the short extension an 8.3 name of one has; when unsure, it can (T5542 S2).
 */
function segmentEnds(segment: string, suffix: string, flags: string): boolean {
  if (!isPattern(segment)) {
    return new RegExp(`^${suffixPattern(suffix)}$`, flags).test(segment);
  }
  return patternCanEnd(segment, suffix, flags) || patternCanEnd(segment, shortExtensionOf(suffix), flags);
}

/** A test of one segment of a pattern path against the guarded path's segment in its place. */
type SegmentTest = (segment: string) => boolean;

/**
 * True when a pattern path's segments can reach the target's: each of the target's segment tests met in turn. A
 * segment the running shell ends (a substitution) reaches the target only in the place of its entry, so one right
 * after a guarded folder reaches its entries, but one after the home does not reach the kit's.
 */
function patternReaches(segments: readonly string[], target: readonly SegmentTest[]): boolean {
  for (const [index, reaches] of target.entries()) {
    const segment = segments[index];
    if (segment === undefined) {
      return false;
    }
    // Only a folder a `cd` named puts one before others (`cd ~/$(x) && rm current`); it stands for one segment there.
    if (segment.includes(REST) && index === segments.length - 1) {
      return index === target.length - 1 && reaches(segment);
    }
    if (!reaches(segment)) {
      return false;
    }
  }
  return true;
}

/**
 * True when a pattern path can be the target folder itself (T5364 R1): as many segments, each able to match. A
 * glob may match the folder's name (`~/.t*`, `~\*`), but a substitution may not, so `~/$(x)` stays open: what it
 * holds is the computed-path class, which Phase 2's read-only install closes.
 */
function patternIsFolder(segments: readonly string[], target: readonly string[], flags: string): boolean {
  return (
    segments.length === target.length &&
    !segments.some((segment) => segment.includes(REST)) &&
    target.every((wanted, index) => segmentReaches(segments[index] ?? '', wanted, flags))
  );
}

/**
 * The guarded place a pattern path can reach, or undefined: its folder part up to the first mark resolved as a file
 * tool's path is (against the cwd, to its real form), then the rest walked segment by segment, `..` taking the one
 * before, and held against each guarded entry's segments and the folder itself (T5355 S2, T5364 R1). A `..` after
 * a segment the running shell ends stays inside it, as that may hold more than one.
 */
async function placeOfPattern(native: string, cwd: string, env: InstallGuardEnv): Promise<GuardedPlace | undefined> {
  const paths = pathsOf(env.platform);
  const mark = native.search(/[\u{E000}-\u{E002}]/u);
  const cut = Math.max(native.lastIndexOf('/', mark), native.lastIndexOf('\\', mark));
  const folder = paths.resolve(cwd, native.slice(0, cut + 1));
  const segments = ((await realKeyOf(folder, env)) ?? keyOf(folder, env)).split('/');
  for (const segment of native.slice(cut + 1).split(/[\\/]+/)) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (!(segments[segments.length - 1] ?? '').includes(REST)) {
        segments.splice(Math.max(1, segments.length - 1));
      }
      continue;
    }
    segments.push(segment);
  }
  const flags = env.platform === 'win32' ? 'i' : '';
  for (const place of env.places) {
    for (const folderKey of await folderKeysOf(place.folder, env)) {
      const head = folderKey.split('/');
      const folder = head.map((wanted): SegmentTest => (segment) => segmentReaches(segment, wanted, flags));
      const names: readonly SegmentTest[] =
        place.whole === true
          ? [() => true]
          : [
              ...place.entries.map((entry): SegmentTest => (segment) => segmentReaches(segment, entry, flags)),
              ...copiedEntries(place).map((entry): SegmentTest => (segment) => segmentIsCopy(segment, entry, flags)),
              ...(place.suffixes ?? []).map((suffix): SegmentTest => (segment) => segmentEnds(segment, suffix, flags)),
            ];
      if (patternIsFolder(segments, head, flags) || names.some((name) => patternReaches(segments, [...folder, name]))) {
        return place;
      }
    }
  }
  return undefined;
}

/**
 * The guarded place a word's path reaches from the folder it runs in, with how, or undefined: a static word as a
 * file tool's path, else as a pattern. The folder is a pattern too after a `cd` to one, and undefined after a `cd`
 * to one nothing is known of, where only an absolute path still names a place.
 */
async function wordReach(path: string, cwd: string | undefined, env: InstallGuardEnv): Promise<{ readonly place: GuardedPlace; readonly how: string } | undefined> {
  const paths = pathsOf(env.platform);
  const native = nativePathOf(path, env.platform);
  if (cwd === undefined && !paths.isAbsolute(native)) {
    return undefined;
  }
  const base = cwd ?? env.cwd;
  if (isPattern(path) || isPattern(base)) {
    // Joined as text, not resolved: a `..` must meet the folder's marks in the walk, never cancel them here.
    const whole = paths.isAbsolute(native) ? native : `${base}${paths.sep}${native}`;
    const place = await placeOfPattern(whole, base, env);
    return place === undefined ? undefined : { place, how: 'a word that only the running shell completes, inside it' };
  }
  if (unheldAliasOf(path, env.platform) !== undefined) {
    const place = env.places.find((candidate) => namesPlacePart(path, candidate, env.platform));
    return place === undefined ? undefined : { place, how: 'a path to it in a spelling the guard cannot hold to one file' };
  }
  const absolute = paths.resolve(base, nativePathOf(openedPathOf(path, env.platform), env.platform));
  const real = await realKeyOf(absolute, env);
  const place = await placeOfKeys([keyOf(absolute, env), ...(real === undefined ? [] : [real])], env);
  return place === undefined ? undefined : { place, how: 'a path in it' };
}

/** A word as a folder command reads it: its path once the shell has read it, or only known when it runs. */
function locationWord(word: ShellWord, path: string | undefined): ShellWord {
  return path === undefined ? { text: word.text, dynamic: true } : { text: path, dynamic: false };
}

/**
 * Why a bash line whose variables the guard cannot follow is refused (T5378): more ways to bind them than
 * {@link MAX_POSSIBLE_READINGS}, which no real line needs, or a `declare` option that may change a value it reads.
 */
function bindingsReason(tool: string): string {
  return (
    `teamrig install guard: this ${tool} line binds its variables in more than ${MAX_POSSIBLE_READINGS} ways, or reads one ` +
    'a declare, typeset, local or readonly option may change (such as -l, -u, -n), so the guard cannot tell ' +
    "whether it writes teamrig's install or a host's hook files. Split it into shorter lines, or drop the option."
  );
}

/** How deep the word pass follows shells that start shells, as the push guard does; past it the line is refused. */
const MAX_NESTING = 8;

/**
 * Why a line whose shells nest past {@link MAX_NESTING} is refused (T5366 R6): what the deepest one runs is unread,
 * and no real line nests that deep, so refusing it costs nothing.
 */
function nestingReason(tool: string): string {
  return (
    `teamrig install guard: this ${tool} line starts shells more than ${MAX_NESTING} deep, past what the guard reads, ` +
    "so it cannot tell whether the line writes teamrig's install or a host's hook files. Run the inner command " +
    'without the extra shells.'
  );
}

/** What the word pass of one tool call carries into every line it reads. */
interface WordWalk {
  /** The tool's name, for the reason. */
  readonly tool: string;
  readonly env: InstallGuardEnv;
  /** The folder and path pairs already held, so a path a line repeats is resolved once. */
  readonly seen: Set<string>;
}

/** The guarded place a command's words and redirection targets reach from the folder it runs in, with how and the word read. */
async function commandReach(
  words: readonly { readonly text: string; readonly path: string | undefined }[],
  at: string | undefined,
  walk: WordWalk,
): Promise<{ readonly place: GuardedPlace; readonly how: string; readonly word: string } | undefined> {
  for (const { text, path } of words) {
    const key = `${at ?? ''}\u{0}${path ?? ''}`;
    if (path === undefined || walk.seen.has(key)) {
      continue;
    }
    walk.seen.add(key);
    const reach = await wordReach(path, at, walk.env);
    if (reach !== undefined) {
      return { ...reach, word: text };
    }
  }
  return undefined;
}

/**
 * The refusal of a script one of whose words reaches a guarded place once its shell has read it; see
 * {@link wordsReply}. A command that runs a line in a shell (`bash -c`, `pwsh -Command`, `cmd /c`, `eval`, a heredoc
 * into `bash`), as the push guard's {@link launch} reader finds it, has that line read the same way in its own
 * dialect (T5365 R4), from a child of the folder it starts in; one run in this same shell (`eval`) moves this one.
 */
async function scriptReply(script: string, dialect: ShellDialect, location: Location, depth: number, walk: WordWalk): Promise<HookReply | undefined> {
  if (depth > MAX_NESTING) {
    return refusal(nestingReason(walk.tool));
  }
  const { env } = walk;
  const wordEnv = { home: env.home, platform: env.platform, variables: env.variables };
  const parsed = parseShell(script, dialect);
  // A bash variable takes each value the line gives it anywhere (`X=~/.teamrig; rm $X/current`, T5364 R3; inside a
  // compound, a function or `declare`, T5378), a pattern value too, which the word's path then globs (T5369).
  const commands = dialect === 'bash' ? resolvePossibleVariables(parsed, env.home) : parsed.commands;
  if (commands === undefined) {
    return refusal(bindingsReason(walk.tool));
  }
  let piped: Feed | undefined;
  let substituted: readonly Feed[] = [];
  for (const command of commands) {
    let stdin = command.stdin;
    // A substitution's commands, read before the command that holds them, sit between a pipe's two ends.
    if (piped !== undefined && command.nesting <= piped.nesting) {
      stdin ??= command.nesting === piped.nesting && !redirectsInput(command) ? piped.body : undefined;
      piped = undefined;
    }
    const held = substituted.filter((feed) => feed.nesting > command.nesting);
    substituted = substituted.filter((feed) => feed.nesting <= command.nesting);
    location.enter(command.subshells);
    const targets = command.redirections.flatMap((redirection) => (redirection.target === undefined ? [] : [redirection.target]));
    const paths = command.words.map((word) => wordPathOf(word, dialect, wordEnv));
    const reach = await commandReach(
      [
        ...command.words.map((word, index) => ({ text: word.text, path: paths[index] })),
        ...targets.map((word) => ({ text: word.text, path: wordPathOf(word, dialect, wordEnv) })),
      ],
      location.dir,
      walk,
    );
    if (reach !== undefined) {
      return refusal(reasonOf(`this ${walk.tool} line names ${reach.how}, and a shell line's writes cannot be told from its reads`, reach.place, walk.env.fileRoutes), [reach.word]);
    }
    const moved = location.apply(
      command.words.map((word, index) => locationWord(word, paths[index])),
      dialect,
    );
    const launched = moved ? undefined : launch(command.words, dialect, stdin);
    if (launched === undefined) {
      continue;
    }
    const printed = stdin !== undefined && stdinUse(command, launched) === 'passed' ? stdin : printedText(command, launched, dialect);
    if (printed !== undefined && pipesOn(command)) {
      piped = { body: printed, nesting: command.nesting };
    } else if (printed !== undefined && command.nesting > 0) {
      substituted = [...substituted, { body: printed, nesting: command.nesting }];
    }
    const run = nestedRun(command, launched, dialect, held);
    if (run === undefined) {
      continue;
    }
    const inner = location.child();
    run.chdirs.forEach((chdir) => inner.moveTo(chdir, dialect));
    const nested = await scriptReply(run.script.text, run.dialect, inner, depth + 1, walk);
    if (nested !== undefined) {
      return nested;
    }
    if (run.sameShell) {
      location.adopt(inner);
    }
  }
  return undefined;
}

/** Text a command prints from the line itself, and how deep in substitutions it sits. */
interface Feed {
  readonly body: ShellWord;
  readonly nesting: number;
}

/** The programs that run a file's lines in the calling bash: `source <(echo ...)` runs what the substitution prints. */
const SOURCES: ReadonlySet<string> = new Set(['source', '.']);

/**
 * The line a command runs in a shell, or undefined: the script its launch reads, else the text the line's own
 * substitutions print (`held`) when it is a shell reading its stdin (`bash -s < <(echo ...)`) or `source` (T5366 R5).
 */
function nestedRun(command: ShellCommand, launched: Launch, dialect: ShellDialect, held: readonly Feed[]): ScriptLaunch | undefined {
  if (launched.kind === 'script') {
    return launched;
  }
  const [first] = held;
  if (first === undefined) {
    return undefined;
  }
  const body: ShellWord = { text: held.map((feed) => feed.body.text).join('\n'), dynamic: held.some((feed) => feed.body.dynamic) };
  if (launched.kind === 'opaque' && launched.stdinScript === true) {
    const fed = launch(command.words, dialect, body);
    return fed.kind === 'script' ? fed : undefined;
  }
  if (dialect === 'bash' && launched.kind === 'program' && !launched.program.dynamic && SOURCES.has(programName(launched.program.text))) {
    return { kind: 'script', script: body, dialect, sameShell: true, from: [], env: launched.env, chdirs: [], runner: launched.runner, runnerArgs: launched.runnerArgs, captured: launched.captured, otherConfig: launched.otherConfig };
  }
  return undefined;
}

/**
 * The refusal of a shell line one of whose words reaches a guarded place once the shell has read it (T5355 S1):
 * quotes and escapes removed, `~` and the environment's variables expanded, resolved against the folder the command
 * runs in, which a `cd`, `pushd` or `Set-Location` earlier in the line moves (T5364 R2), as the push guard's
 * {@link Location} follows it. This holds the spellings the line's raw text hides (`..`, a quote inside a name, a
 * glob, a path relative to any cwd), in the line and in each line a nested shell runs.
 */
async function wordsReply(call: ShellCall, cwd: string, env: InstallGuardEnv): Promise<HookReply | undefined> {
  const readings = readingsOf(call);
  const walk: WordWalk = { tool: call.name, env, seen: new Set<string>() };
  for (const reading of readings) {
    const reply = await scriptReply(reading, call.dialect, new Location(cwd, env.home, pathsOf(env.platform)), 0, walk);
    if (reply !== undefined) {
      return reply;
    }
  }
  return undefined;
}

/**
 * The refusal of a line of only teamrig record commands one of whose words, its prose left out
 * (`recordWordsOfLine`), reaches a guarded place: the same reading {@link scriptReply} gives each word.
 */
async function recordReply(call: ShellCall, words: readonly ShellWord[], cwd: string, env: InstallGuardEnv): Promise<HookReply | undefined> {
  const wordEnv = { home: env.home, platform: env.platform, variables: env.variables };
  const walk: WordWalk = { tool: call.name, env, seen: new Set<string>() };
  const at = new Location(cwd, env.home, pathsOf(env.platform)).dir;
  const reach = await commandReach(
    words.map((word) => ({ text: word.text, path: wordPathOf(word, call.dialect, wordEnv) })),
    at,
    walk,
  );
  return reach === undefined
    ? undefined
    : refusal(reasonOf(`this ${call.name} line names ${reach.how}, and a shell line's writes cannot be told from its reads`, reach.place, env.fileRoutes), [reach.word]);
}

/**
 * Why a shell line reaches a guarded place, with the path or words reached, or undefined when it names none; a line
 * of only teamrig record commands by its words without their prose (`record`), any other by its raw text.
 */
async function shellReach(
  call: ShellCall,
  cwd: string,
  place: GuardedPlace,
  env: InstallGuardEnv,
  record: readonly ShellWord[] | undefined,
): Promise<{ readonly reason: string; readonly reached: readonly string[] } | undefined> {
  const cwdKey = keyOf(cwd, env);
  const readings = record === undefined ? readingsOf(call) : record.map((word) => word.text);
  const wordTexts = record === undefined ? readings.flatMap((reading) => wordsOf(reading, call)) : readings;
  for (const folderKey of await folderKeysOf(place.folder, env)) {
    if (entryKeyPattern(folderKey, place).test(cwdKey)) {
      return { reason: `this ${call.name} line runs in ${cwd}`, reached: [cwd] };
    }
    const spellings = `(?:${folderSpellings(folderKey, cwd, env).join('|')})`;
    const entry = new RegExp(`${spellings}[\\\\/]+${entriesPattern(place)}${SEGMENT_END}`, 'i');
    const entryMatch = readings.map((reading) => entry.exec(reading)).find((found) => found !== null);
    if (entryMatch !== undefined) {
      return { reason: `this ${call.name} line names a path in it, and a shell line's writes cannot be told from its reads`, reached: [entryMatch[0]] };
    }
    const folder = new RegExp(`${spellings}${SEGMENT_END}`, 'i');
    const folderMatch = readings.map((reading) => folder.exec(reading)).find((found) => found !== null);
    const named = cwdKey === folderKey || folderMatch !== undefined;
    const word = new RegExp(`^(?:\\.[\\\\/]+)?${entriesPattern(place)}(?:[\\\\/]|$)`, 'i');
    const matchedWord = wordTexts.find((text) => word.test(text));
    if (named && matchedWord !== undefined) {
      return {
        reason: `this ${call.name} line names the folder and one of its guarded entries, and a shell line's writes cannot be told from its reads`,
        reached: [folderMatch === undefined ? cwd : folderMatch[0], matchedWord],
      };
    }
  }
  return undefined;
}

/** The reply to a shell or file tool call before it runs: a refusal when it reaches a guarded place, else none. */
export async function installGuardReply(event: HookEvent, env: InstallGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  const cwd = event.cwd ?? env.cwd;
  if (call?.kind === 'edit') {
    return editReply(call, cwd, env);
  }
  if (call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  // `teamrig view` only reads, only in the guarded places, so a line that runs it alone is no write (T7703).
  if (isLoneTeamrigView(call)) {
    return undefined;
  }
  // A path in a teamrig note is text the register stores (T6785, item 11 of security's 12-08 refusal triage).
  const record = recordWordsOfLine(readingsOf(call), { cwd, home: env.home, dialect: call.dialect });
  for (const place of env.places) {
    const reach = await shellReach(call, cwd, place, env, record);
    if (reach !== undefined) {
      return refusal(reasonOf(reach.reason, place, env.fileRoutes), reach.reached);
    }
  }
  return record === undefined ? wordsReply(call, cwd, env) : recordReply(call, record, cwd, env);
}
