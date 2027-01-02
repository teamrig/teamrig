/**
 * The host-word check of the docs: how often each page a user of any AI CLI reads names one AI CLI, counted so the
 * count can only fall. A page says the step, and a table or the parity page says what differs per host. The guide's
 * pages are skills, which provider-words counts already (tools/ci/provider-words.ts).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type SourceFile, filesUnder } from '../ci/core-words.ts';

/** The check's baseline file from the repo root. */
export const BASELINE = 'tools/docs/doc-host-words.json';

/**
 * The pages (or folders) that may name a host: the parity page compares the hosts, a design or a proof weighs one by
 * nature, and the commands page is a copy of the help text, whose words host-words counts in `src`.
 */
export const EXEMPT_PAGES = ['docs/parity.md', 'docs/commands.md', 'docs/design/', 'docs/proofs/'] as const;

const README = 'README.md';

/** Whether the check reads a file: the README or a Markdown page of `docs` that is not exempt. */
export function isCountedPage(path: string): boolean {
  if (path === README) return true;
  return path.startsWith('docs/') && path.endsWith('.md') && !EXEMPT_PAGES.some((exempt) => path.startsWith(exempt));
}

/** The pages the check counts in the repo at `root`, whole: a fence or a comment is text a reader or an editor meets too. */
export function countedPages(root: string): readonly SourceFile[] {
  const readme = join(root, README);
  const front = existsSync(readme) ? [{ path: README, text: readFileSync(readme, 'utf8') }] : [];
  return [...front, ...filesUnder(root, 'docs', isCountedPage)];
}

/** The field of the baseline file that holds its counts and the comment it opens with. */
export const BASELINE_FILE = {
  field: 'pages',
  comment:
    'The host-word check of the docs (tools/docs/doc-host-words-cli.ts): how many times the README and each page of docs names an AI CLI, the parity, commands, design and proof pages aside. A count may fall, never rise, and a page not listed may name none; `--write` records a fall and refuses a rise.',
} as const;
