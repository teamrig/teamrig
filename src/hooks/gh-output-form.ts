import type { OutputForm } from '../outside-text/flags.ts';
import { mayPrintJson } from './gh-json.ts';

/** The flags that make `gh run view` print the log of a run's jobs. */
const LOG_FLAGS: ReadonlySet<string> = new Set(['--log', '--log-failed']);

/** Whether the call prints a diff or a job log; the command is read where it opens the call, and nowhere else. */
function printsRaw([group, command, ...rest]: readonly string[]): boolean {
  if (group === 'pr' && command === 'diff') {
    return true;
  }
  const end = rest.indexOf('--');
  const flags = end === -1 ? rest : rest.slice(0, end);
  return group === 'run' && command === 'view' && flags.some((word) => LOG_FLAGS.has(word));
}

/**
 * The form of what the gh call of `words` (after `gh`) prints. It is told by the caller's own words alone, never by the
 * output, so no outsider can pick the form with fewer flags; a call it is unsure of prints text, which gets them all.
 */
export function ghOutputFormOf(words: readonly string[]): OutputForm {
  if (mayPrintJson(words)) {
    return 'json';
  }
  return printsRaw(words) ? 'raw' : 'text';
}
