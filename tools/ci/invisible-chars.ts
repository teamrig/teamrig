/**
 * The invisible-character check: no text file the repo holds carries a raw format character (Unicode category Cf: a
 * zero-width space or joiner, a direction mark, override or isolate, a byte order mark, a soft hyphen) or a raw line or
 * paragraph separator (Zl, Zp). An editor and a diff show none of them, yet each changes what a line says or how it
 * runs: a direction override reorders the text a reviewer sees, a zero-width character splits a word a check matches,
 * a separator ends a line a parser reads on. A file that needs one spells its escape, which every reader sees.
 */

export interface TextFile {
  /** From the repo root, with `/`. */
  readonly path: string;
  readonly text: string;
}

export interface InvisibleHit {
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** From 1, in code points, so a character past U+FFFF counts once. */
  readonly column: number;
  readonly codePoint: number;
}

/** Any character of the three categories, to pass over a file holding none without splitting it. */
const ANY_INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}]/u;
/** One character that is of them. */
const INVISIBLE = /^[\p{Cf}\p{Zl}\p{Zp}]$/u;

function codePointOf(char: string): number {
  const value = char.codePointAt(0);
  if (value === undefined) throw new Error('an empty character has no code point');
  return value;
}

function lineHits(path: string, text: string, line: number): readonly InvisibleHit[] {
  return [...text].flatMap((char, index) => (INVISIBLE.test(char) ? [{ path, line, column: index + 1, codePoint: codePointOf(char) }] : []));
}

/** Every raw invisible character of the files, by file, line and column; a line ends only at `\n`. */
export function invisibleHits(files: readonly TextFile[]): readonly InvisibleHit[] {
  return files.flatMap((file) => (ANY_INVISIBLE.test(file.text) ? file.text.split('\n').flatMap((text, index) => lineHits(file.path, text, index + 1)) : []));
}

/** `U+200B`, four hex digits at least, as Unicode names a code point. */
export function codePointName(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function hitLine(hit: InvisibleHit): string {
  return `${hit.path}:${hit.line}:${hit.column}: ${codePointName(hit.codePoint)}`;
}
