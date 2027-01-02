import type { ShellWord } from '../push-guard/tokenizer.ts';
import { ghCommandSlotOf } from './gh-writes.ts';

/**
 * The gh calls that wait until checks or a run end (T8225). `teamrig gh` stops each run at its time limit, and a
 * watch cut there reads like an answer, so it refuses one and names the read that answers at once. The exec guard's
 * check on raw reads names the same read, so its refusal never points at a line `teamrig gh` refuses.
 */

/** A gh call that watches: the command, and the one-time read to run in its place. */
export interface GhWatch {
  readonly what: string;
  readonly instead: string;
}

/** What both refusals add to the read they name. */
export const READ_AGAIN = 'It reads once and does not wait: read it again later.';

const CHECKS_ONCE = '`teamrig gh -- pr checks <number> -R <owner>/<name>`';
const RUN_ONCE = '`teamrig gh -- run view <id> -R <owner>/<name>`';

/** `--watch`, alone or with the value written against it, which is the only way gh reads one for a switch. */
const WATCH_FLAG = /^--watch(?:=(.*))?$/su;

/** The values gh reads as off; any other turns the watch on or is gh's own error. */
const OFF: ReadonlySet<string> = new Set(['0', 'f', 'F', 'false', 'FALSE', 'False']);

/** True when the call's last `--watch` is on: gh lets the last one win. */
function watchIsOn(words: readonly ShellWord[]): boolean {
  const last = words.flatMap((word) => {
    const match = WATCH_FLAG.exec(word.text);
    return match === null ? [] : [match[1]];
  }).at(-1);
  return words.some((word) => WATCH_FLAG.test(word.text)) && (last === undefined || !OFF.has(last));
}

/** The watch a gh call's words (after `gh`) start, or undefined for a call that ends by itself or only prints its help. */
export function ghWatchOf(words: readonly ShellWord[]): GhWatch | undefined {
  const [group] = words;
  if (group === undefined) {
    return undefined;
  }
  const slot = ghCommandSlotOf(words.slice(1));
  if (slot.kind !== 'command' || slot.command === undefined || slot.rest.some((word) => word.text === '--help' || word.text === '-h')) {
    return undefined;
  }
  const command = `${group.text} ${slot.command.text}`;
  if (command === 'run watch') {
    return { what: 'gh run watch', instead: RUN_ONCE };
  }
  return command === 'pr checks' && watchIsOn(slot.rest) ? { what: 'gh pr checks --watch', instead: CHECKS_ONCE } : undefined;
}
