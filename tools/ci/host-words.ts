/**
 * The host-word check of the core (docs/design/host-neutral-core.md): how often each source file outside the host
 * adapters names one AI CLI in its code, counted so the count can only fall. The core says what it needs through a
 * host port; only the adapter of a host names that host's files, programs, variables and payload words.
 */

import ts from 'typescript';
import type { Declarations } from '../../src/composition/loader.ts';

/** One source file: its path from the repo root with `/`, and its text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** The folders under `src` whose files may name a host: the host adapters themselves, and the fakes the specs use. */
const OWN_HOST_FOLDERS = ['src/adapters/hosts/', 'src/testing/'] as const;

/** Whether the check reads a file: a source file of `src` that is no spec and sits outside the folders above. */
export function isCoreFile(path: string): boolean {
  if (!path.startsWith('src/') || !path.endsWith('.ts') || path.endsWith('.test.ts')) return false;
  return !OWN_HOST_FOLDERS.some((folder) => path.startsWith(folder));
}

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

/**
 * The text with every comment blanked out, each of its characters but a line break turned to a space, so lines and
 * columns stay where they were. A comment naming a host states a fact about it and is no coupling; code and the text
 * a user reads are.
 */
export function codeText(path: string, text: string): string {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const ranges = new Map<number, number>();
  const note = (found: readonly ts.CommentRange[] | undefined): void => {
    for (const range of found ?? []) ranges.set(range.pos, range.end);
  };
  const visit = (node: ts.Node): void => {
    note(ts.getLeadingCommentRanges(text, node.getFullStart()));
    note(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  let blanked = text;
  for (const [pos, end] of ranges) {
    blanked = `${blanked.slice(0, pos)}${blanked.slice(pos, end).replace(/[^\r\n]/g, ' ')}${blanked.slice(end)}`;
  }
  return blanked;
}

export interface HostHit {
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** The product word matched, in lower case. */
  readonly word: string;
}

/** Every host word the code of each core file names, one hit per match, by file, then line, then word. */
export function hostHits(files: readonly SourceFile[], words: readonly string[]): readonly HostHit[] {
  const patterns = words.map((word) => ({ word, pattern: new RegExp(word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi') }));
  return files
    .filter((file) => isCoreFile(file.path))
    .flatMap((file) =>
      codeText(file.path, file.text)
        .split('\n')
        .flatMap((text, index) => patterns.flatMap(({ word, pattern }) => [...text.matchAll(pattern)].map(() => ({ path: file.path, line: index + 1, word })))),
    );
}

/** How many hits each core file has, only the files with one, sorted by path: the allow-list the check holds. */
export function fileCounts(hits: readonly HostHit[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const hit of hits) counts.set(hit.path, (counts.get(hit.path) ?? 0) + 1);
  return new Map([...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The baseline file of the check, the field that holds its counts and the comment it opens with. */
export const BASELINE_FILE = {
  field: 'files',
  comment:
    'The host-word check (tools/ci/host-words-cli.ts): how many times each source file outside the host adapters names an AI CLI in its code, comments aside. A count may fall, never rise, and a file not listed may name none; `--write` records a fall and refuses a rise. Each file waits on its slice in docs/design/host-neutral-core.md.',
} as const;

export function hitLine(hit: HostHit): string {
  return `${hit.path}:${hit.line}: ${hit.word}`;
}
