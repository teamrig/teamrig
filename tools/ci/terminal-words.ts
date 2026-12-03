/**
 * The terminal-word check of the core (T6335): how often each source file outside the terminal adapters names one
 * terminal in its code, counted so the count can only fall. Core picks, opens, splits and finds a pane through the
 * terminal port and the declared place; only a terminal's adapter names its program, variables and window class.
 */

import type { Declarations } from '../../src/composition/loader.ts';

/**
 * The folders and files that may name a terminal: the terminal adapters, the fakes the specs use, and the adapter
 * table that lists every adapter by its module.
 */
export const OWN_TERMINAL_FOLDERS = ['src/adapters/terminals/', 'src/testing/', 'src/composition/adapters.ts'] as const;

/**
 * Declarations whose words name a mode, not a product: `headless` (no window at all) is a plain word core uses for
 * conhost's hidden console, a print-mode model run and a check with no screen, none of which picks a terminal.
 */
const MODE_TERMINALS: ReadonlySet<string> = new Set(['headless']);

/**
 * Each terminal's words in lower case: its id, its name, the variable it sets in its panes and the class of its
 * windows (`windows-terminal`, `windows terminal`, `wt_session`, `cascadia_hosting_window_class`). The check matches a
 * word anywhere in a word, so a word holding another listed one is dropped: the shorter counts each place once. A
 * declaration the loader refused stops the check: counting without its words would read as a fall.
 */
export function terminalWords({ terminals }: Declarations): readonly string[] {
  const refused = terminals.flatMap((load) => (load.kind === 'refused' ? [`${load.id} (${load.notices.join('; ')})`] : []));
  if (refused.length > 0) throw new Error(`cannot read the words of ${refused.join(', ')}`);
  const words = terminals.flatMap((load) => {
    if (load.kind !== 'loaded' || MODE_TERMINALS.has(load.value.id)) return [];
    const { id, name, place } = load.value;
    return [id, name, place?.inside, place?.windowClass].flatMap((word) => (word === undefined || word.trim() === '' ? [] : [word.trim().toLowerCase()]));
  });
  const unique = [...new Set(words)];
  return unique.filter((word) => !unique.some((other) => other !== word && word.includes(other)));
}

/** The baseline file of the check, the field that holds its counts and the comment it opens with. */
export const BASELINE_FILE = {
  field: 'files',
  comment:
    'The terminal-word check (tools/ci/terminal-words-cli.ts): how many times each source file outside the terminal adapters names a terminal in its code, comments aside. A count may fall, never rise, and a file not listed may name none; `--write` records a fall and refuses a rise.',
} as const;
