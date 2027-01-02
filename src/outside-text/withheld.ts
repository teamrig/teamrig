import type { Flag, FlagKind } from './flags.ts';
import { drawnLine, unseenWritten } from './unseen.ts';
import { linesOf } from './visible-code.ts';
import { namesOneOf } from './whole-name.ts';

/**
 * A held text for the sessions that judge it: each line that offers something to open, install or run is left out whole,
 * so what they read can be weighed and not followed. What the text hides stays, written as escapes: it is part of what
 * they judge.
 */

/** What stands for a line left out. It offers nothing itself, so the lines that stay can be screened with it. */
export const WITHHELD_LINE = '[line withheld: it offers something to open, install or run]';
/** What stands for a whole text whose offers run over its lines, so leaving single lines out does not take them away. */
export const WITHHELD_TEXT = '[text withheld: what it offers runs over more than one line]';

const WITHHELD_KINDS: ReadonlySet<FlagKind> = new Set<FlagKind>(['repository', 'package', 'link', 'piped-download']);

/** Whether one of `flags` is of something a reader could open, install or run. */
export function offersSomething(flags: readonly Flag[]): boolean {
  return flags.some(({ kind }) => WITHHELD_KINDS.has(kind));
}

/** A name that starts with its host: the host has a dot, and a scope (`@scope/name`) is none. */
const AFTER_HOST = /^[^/@\s]+\.[^/\s]+\/(.+)$/u;

/** `names`, and each that starts with its host without it too: `evil/tool` says as much as the same name after its host. */
function spellingsOf(names: readonly string[]): readonly string[] {
  return names.flatMap((name) => {
    const short = AFTER_HOST.exec(name)?.[1];
    return short === undefined ? [name] : [name, short];
  });
}

/**
 * The lines of the raw `text` with its offers left out. `names` are those the screen found in the whole text, as a line
 * read alone no longer shows that it stands in a code block; `offers` screens a part of it. Each line is read as it
 * stands, as it is drawn and without what is not drawn, so a mark inside a name hides it from none of them.
 */
export function withheldLines(text: string, names: readonly string[], offers: (part: string) => boolean): readonly string[] {
  const spellings = spellingsOf(names);
  const lines = linesOf(text);
  // Each different line is judged once, as an outsider may send tens of thousands that are the same.
  const withheld = new Set(
    [...new Set(lines)].filter((line) => {
      const readings = new Set([line, drawnLine(line), unseenWritten(line, () => '')]);
      return [...readings].some((reading) => namesOneOf(reading, spellings) || offers(reading));
    }),
  );
  const kept = lines.map((line) => (withheld.has(line) ? WITHHELD_LINE : line));
  return offers(kept.join('\n')) ? [WITHHELD_TEXT] : kept.map(drawnLine);
}
