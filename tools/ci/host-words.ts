/**
 * The host-word check of the core (docs/design/host-neutral-core.md): how often each source file outside the host
 * adapters names one AI CLI in its code, counted so the count can only fall. The core says what it needs through a
 * host port; only the adapter of a host names that host's files, programs, variables and payload words.
 */

import type { Declarations } from '../../src/composition/loader.ts';

/** The folders under `src` whose files may name a host: the host adapters themselves, and the fakes the specs use. */
export const OWN_HOST_FOLDERS = ['src/adapters/hosts/', 'src/testing/'] as const;

/**
 * Each host's product word, the first word of its name in lower case (`Claude Code` gives `claude`), one per host. The
 * check matches it anywhere in a word, so `CLAUDE_PROJECT_DIR`, `.claude`, `claudeDir` and `claude-code` all count. A
 * declaration the loader refused stops the check: counting without its word would read as a fall.
 */
export function hostWords({ hosts }: Declarations): readonly string[] {
  const refused = hosts.flatMap((load) => (load.kind === 'refused' ? [`${load.id} (${load.notices.join('; ')})`] : []));
  if (refused.length > 0) throw new Error(`cannot read the name of ${refused.join(', ')}`);
  const words = hosts.flatMap((load) => (load.kind === 'loaded' ? [productWord(load.value.name)] : []));
  return [...new Set(words)];
}

function productWord(name: string): string {
  const word = name.trim().split(/\s+/)[0] ?? '';
  if (word === '') throw new Error('a host declares an empty name');
  return word.toLowerCase();
}

/** The baseline file of the check, the field that holds its counts and the comment it opens with. */
export const BASELINE_FILE = {
  field: 'files',
  comment:
    'The host-word check (tools/ci/host-words-cli.ts): how many times each source file outside the host adapters names an AI CLI in its code, comments aside. A count may fall, never rise, and a file not listed may name none; `--write` records a fall and refuses a rise. Each file waits on its slice in docs/design/host-neutral-core.md.',
} as const;
