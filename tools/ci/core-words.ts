/**
 * The engine of the core word checks (host-words, terminal-words): how often each source file of `src` outside the
 * folders an adapter kind owns names one of that kind's products in its code, comments aside, so a check can hold each
 * count to fall only. The words and the owned folders are each check's own.
 */

import ts from 'typescript';

/** One source file: its path from the repo root with `/`, and its text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/**
 * Whether a check reads a file: a source file of `src` that is no spec and starts with none of `ownFolders`, the
 * folders (or files) that may name the check's products.
 */
export function isCoreFile(path: string, ownFolders: readonly string[]): boolean {
  if (!path.startsWith('src/') || !path.endsWith('.ts') || path.endsWith('.test.ts')) return false;
  return !ownFolders.some((folder) => path.startsWith(folder));
}

/**
 * The text with every comment blanked out, each of its characters but a line break turned to a space, so lines and
 * columns stay where they were. A comment naming a product states a fact about it and is no coupling; code and the
 * text a user reads are.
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

export interface WordHit {
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** The word matched, as the list spells it. */
  readonly word: string;
}

/**
 * Every word the code of each core file names, anywhere in a word and case-blind, one hit per match, by file, then
 * line, then word.
 */
export function wordHits(files: readonly SourceFile[], words: readonly string[], ownFolders: readonly string[]): readonly WordHit[] {
  const patterns = words.map((word) => ({ word, pattern: new RegExp(word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi') }));
  return files
    .filter((file) => isCoreFile(file.path, ownFolders))
    .flatMap((file) =>
      codeText(file.path, file.text)
        .split('\n')
        .flatMap((text, index) => patterns.flatMap(({ word, pattern }) => [...text.matchAll(pattern)].map(() => ({ path: file.path, line: index + 1, word })))),
    );
}

/** How many hits each core file has, only the files with one, sorted by path: the allow-list a check holds. */
export function fileCounts(hits: readonly WordHit[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const hit of hits) counts.set(hit.path, (counts.get(hit.path) ?? 0) + 1);
  return new Map([...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function hitLine(hit: WordHit): string {
  return `${hit.path}:${hit.line}: ${hit.word}`;
}
