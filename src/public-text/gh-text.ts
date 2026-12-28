import { apiFlagOf, flagOf, ghCommandSlotOf } from '../hooks/gh-writes.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';

/**
 * The text a gh call sends, read from its words (#3599 slice 1): the flags that carry text (`--title`, `--body`,
 * `--notes`, `--subject`, `--description`), the flags that name a file of it (`--body-file`, `--notes-file`), and a
 * `gh api` call's fields (`-f`, `-F`, a `-F` value `@file`) and `--input`. A file is read at call time. Text from stdin
 * (`-`, `@-`) or a word only known when the line runs cannot be read, so it is named as such, never passed as clean.
 * So is text gh builds itself when it runs: `pr create --fill` from the commits, `release create --notes-from-tag`
 * from the tag's message.
 */

/** One piece of text a call sends, as its flag names it. */
export type GhText =
  | { readonly kind: 'text'; readonly source: string; readonly text: string }
  | { readonly kind: 'file'; readonly source: string; readonly path: string }
  | { readonly kind: 'unreadable'; readonly source: string; readonly why: string };

/** The flags of gh's non-api commands whose value is text the call sends, by every spelling, to the long name. */
const TEXT_FLAGS: ReadonlyMap<string, string> = new Map([
  ['--title', '--title'],
  ['-t', '--title'],
  ['--body', '--body'],
  ['-b', '--body'],
  ['--notes', '--notes'],
  ['-n', '--notes'],
  ['--subject', '--subject'],
  ['--description', '--description'],
  // Long name only: `-d` is `--desc` for gist create but the `--draft` switch, with no value, for pr create.
  ['--desc', '--desc'],
]);

/** The flags of gh's non-api commands whose value names a file of text the call sends. */
const FILE_FLAGS: ReadonlyMap<string, string> = new Map([
  ['--body-file', '--body-file'],
  ['-F', '--body-file'],
  ['--notes-file', '--notes-file'],
]);

/** The switches by which a command has gh build its text when it runs, by command, each spelling to the long name and why. */
const BUILT_BY_GH: ReadonlyMap<string, ReadonlyMap<string, { readonly source: string; readonly why: string }>> = new Map([
  [
    'pr create',
    new Map([
      ['--fill', { source: '--fill', why: 'gh builds it from the commits' }],
      ['-f', { source: '--fill', why: 'gh builds it from the commits' }],
      ['--fill-first', { source: '--fill-first', why: 'gh builds it from the first commit' }],
      ['--fill-verbose', { source: '--fill-verbose', why: 'gh builds it from the commits' }],
    ]),
  ],
  ['release create', new Map([['--notes-from-tag', { source: '--notes-from-tag', why: "gh builds it from the tag's message" }]])],
]);

/** Every long switch of BUILT_BY_GH, for a call whose command the check cannot tell. */
const BUILT_ANY: ReadonlyMap<string, { readonly source: string; readonly why: string }> = new Map(
  [...BUILT_BY_GH.values()].flatMap((switches) => [...switches].filter(([name]) => name.startsWith('--'))),
);

/**
 * The switches by which the call `words` (after `gh`) has gh build its text: its command found as gh finds it, past a
 * `-R`/`--repo` before it (gh-writes.ts `ghCommandSlotOf`), with `new`, gh's alias of `create`, read as `create`. A
 * command the check cannot tell gets every long switch, since `-f` means something else elsewhere.
 */
function builtSwitchesOf(words: readonly ShellWord[]): ReadonlyMap<string, { readonly source: string; readonly why: string }> | undefined {
  const group = words[0];
  if (group === undefined) {
    return undefined;
  }
  const slot = ghCommandSlotOf(words.slice(1));
  if (slot.kind === 'help') {
    return undefined;
  }
  if (slot.kind === 'unread' || group.dynamic || slot.command?.dynamic === true) {
    return BUILT_ANY;
  }
  const command = slot.command?.text === 'new' ? 'create' : slot.command?.text;
  return command === undefined ? undefined : BUILT_BY_GH.get(`${group.text} ${command}`);
}

/** `gh api`'s fields:`-f` takes its value as text; `-F` reads `@file` (and `@-`, stdin) as the file's text. */
const API_RAW_FIELDS: ReadonlySet<string> = new Set(['-f', '--raw-field']);
const API_FIELDS: ReadonlySet<string> = new Set(['-F', '--field']);
const API_INPUT = '--input';

/** Why a value only known when the line runs cannot be read. */
const BUILT = 'it is built when the line runs';
/** Why stdin cannot be read. */
const STDIN = 'it is read from stdin';

/** A flag's value: attached (`--body=x`, `-bx`) or the next word; the index of the last word it took. */
function valueAt(words: readonly ShellWord[], index: number, attached: string | undefined): { readonly word: ShellWord | undefined; readonly text: string | undefined; readonly last: number } {
  if (attached !== undefined) {
    const word = words[index];
    return { word, text: attached, last: index };
  }
  const word = words[index + 1];
  return { word, text: word?.text, last: index + 1 };
}

/** A text value, or why it cannot be read. */
function textOf(source: string, word: ShellWord | undefined, text: string | undefined): GhText {
  if (word === undefined || text === undefined) {
    return { kind: 'unreadable', source, why: 'it has no value' };
  }
  return word.dynamic ? { kind: 'unreadable', source, why: BUILT } : { kind: 'text', source, text };
}

/** A file value, or why it cannot be read. */
function fileOf(source: string, word: ShellWord | undefined, path: string | undefined): GhText {
  if (word === undefined || path === undefined) {
    return { kind: 'unreadable', source, why: 'it has no value' };
  }
  if (word.dynamic) {
    return { kind: 'unreadable', source, why: BUILT };
  }
  return path === '-' ? { kind: 'unreadable', source, why: STDIN } : { kind: 'file', source, path };
}

/** A `gh api` field (`key=value`): its value, a file for `-F key=@file`. */
function apiFieldOf(source: string, word: ShellWord | undefined, text: string | undefined, reads: boolean): GhText {
  if (word === undefined || text === undefined) {
    return { kind: 'unreadable', source, why: 'it has no value' };
  }
  if (word.dynamic) {
    return { kind: 'unreadable', source, why: BUILT };
  }
  const equals = text.indexOf('=');
  const value = equals === -1 ? '' : text.slice(equals + 1);
  if (reads && value.startsWith('@')) {
    const path = value.slice(1);
    return path === '-' ? { kind: 'unreadable', source, why: STDIN } : { kind: 'file', source, path };
  }
  return { kind: 'text', source, text: value };
}

/** The text a `gh api` call sends: its fields and `--input`. */
function apiTextsOf(words: readonly ShellWord[]): GhText[] {
  const texts: GhText[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined || !word.text.startsWith('-')) {
      continue;
    }
    const flag = apiFlagOf(word.text);
    const raw = API_RAW_FIELDS.has(flag.name);
    if (raw || API_FIELDS.has(flag.name)) {
      const value = valueAt(words, index, flag.value);
      texts.push(apiFieldOf(flag.name, value.word, value.text, !raw));
      index = value.last;
    } else if (flag.name === API_INPUT) {
      const value = valueAt(words, index, flag.value);
      texts.push(fileOf(API_INPUT, value.word, value.text));
      index = value.last;
    }
  }
  return texts;
}

/** Every piece of text the gh call `words` (after `gh`) sends, in the order its flags give them. */
export function ghTextsOf(words: readonly ShellWord[]): GhText[] {
  if (words[0]?.text === 'api') {
    return apiTextsOf(words.slice(1));
  }
  const texts: GhText[] = [];
  const built = builtSwitchesOf(words);
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined || !word.text.startsWith('-')) {
      continue;
    }
    if (word.text === '--') {
      break;
    }
    const flag = flagOf(word.text);
    const text = TEXT_FLAGS.get(flag.name);
    const file = FILE_FLAGS.get(flag.name);
    const switched = built?.get(flag.name);
    if (switched !== undefined && flag.value !== 'false') {
      texts.push({ kind: 'unreadable', source: switched.source, why: switched.why });
    } else if (text !== undefined) {
      const value = valueAt(words, index, flag.value);
      texts.push(textOf(text, value.word, value.text));
      index = value.last;
    } else if (file !== undefined) {
      const value = valueAt(words, index, flag.value);
      texts.push(fileOf(file, value.word, value.text));
      index = value.last;
    }
  }
  return texts;
}
