import { createHash } from 'node:crypto';
import { KIT_NAME } from '../core/home.ts';
import { callsHookLine, type HookLine } from './hook-lines.ts';

/**
 * The marked block `teamrig install` puts into one git hook script (T7021, security conditions T6953 C3 and C4): the
 * hook lines the script does not call yet, between two marker lines, so a rerun finds and keeps it and `kit uninstall`
 * takes out the block alone, leaving the script's own lines as they were. The block goes right after the `#!` line
 * (T7055): before any line of the script's own, so no `exit`, `exec`, branch, here-document, `shift` or `set --` of
 * theirs can skip it or change the `"$1"` git gave, and a line reading git's stdin reads it first and gives it back. Only a sh
 * script takes it: a file with another shebang, none, or binary content is refused, since its lines would not run as
 * sh. A missing script becomes a new `#!/bin/sh` one.
 */

export const BLOCK_START = `# >>> ${KIT_NAME} hooks >>>`;
export const BLOCK_END = `# <<< ${KIT_NAME} hooks <<<`;
const BLOCK_NOTE = `# ${KIT_NAME} install added these lines; ${KIT_NAME} kit uninstall takes them out.`;
const NEW_SCRIPT_SHEBANG = '#!/bin/sh';

/** A shebang sh runs: sh, or bash and dash, which run sh lines alike; directly or through env. */
const SH_SHEBANG = /^#!\s*(?:\/usr\/bin\/env\s+)?(?:\/\S*\/)?(?:sh|bash|dash)(?:\s|$)/;

/** The shell variable a stdin-reading line's block holds git's stdin in, and the here-document end that gives it back. */
const STDIN_VARIABLE = `${KIT_NAME}_stdin`;
const STDIN_END = `${KIT_NAME.toUpperCase()}_STDIN`;

/** What adding the block does to a script. */
export type BlockAdd =
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'refused'; readonly problem: string }
  | {
      readonly kind: 'changed';
      readonly text: string;
      /** The hook lines the block holds, in order. */
      readonly lines: readonly string[];
      /** The block's digest, which `kit uninstall` checks before it takes the block out. */
      readonly digest: string;
      /** True when there was no script and this is a new one. */
      readonly created: boolean;
      /** True when the script had no line end after its last line and the block, at the end, added one. */
      readonly newlineAdded: boolean;
    };

/** What taking the block out of a script does. */
export type BlockRemoval =
  | { readonly kind: 'absent' }
  | { readonly kind: 'edited' }
  | {
      readonly kind: 'removed';
      /** The script without the block; undefined when install made the file and nothing but its shebang is left. */
      readonly text: string | undefined;
    };

/** What install recorded of the block it put into one script. */
export interface RecordedBlock {
  readonly digest: string;
  readonly created: boolean;
  readonly newlineAdded: boolean;
}

/** A script split into lines by its own line end. */
interface ScriptLines {
  readonly eol: string;
  readonly lines: readonly string[];
  /** Whether the text ended with a line end. */
  readonly endsWithEol: boolean;
}

function splitScript(text: string): ScriptLines {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const parts = text.split(eol);
  const endsWithEol = parts[parts.length - 1] === '';
  return { eol, lines: endsWithEol ? parts.slice(0, -1) : parts, endsWithEol };
}

function joinScript(lines: readonly string[], eol: string, endsWithEol: boolean): string {
  return lines.join(eol) + (endsWithEol ? eol : '');
}

/**
 * The lines that run one hook line. One that reads git's stdin reads it into a variable, gets it piped, then the
 * script's stdin is set back to the same text (none: empty), so the script's own `read` lines after the block see it.
 * A PENDING line prints these same lines for the person to paste, so the two never drift (T7055 F1).
 */
export function runLines(hookLine: HookLine): string[] {
  if (hookLine.readsStdin !== true) {
    return [hookLine.line];
  }
  return [
    `${STDIN_VARIABLE}=$(cat)`,
    `printf '%s\\n' "\$${STDIN_VARIABLE}" | ${hookLine.line}`,
    `if [ -n "\$${STDIN_VARIABLE}" ]; then`,
    `exec <<${STDIN_END}`,
    `\$${STDIN_VARIABLE}`,
    STDIN_END,
    'else',
    'exec </dev/null',
    'fi',
  ];
}

/** The block's lines for the hook lines given, markers included. */
function blockLines(hookLines: readonly HookLine[]): string[] {
  return [BLOCK_START, BLOCK_NOTE, ...hookLines.flatMap(runLines), BLOCK_END];
}

/** The digest of a block's lines, the same whatever line end the script uses. */
export function blockDigest(lines: readonly string[]): string {
  return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

/** Where the block stands in the lines: start and end index, or why it cannot be read; undefined when there is none. */
function findBlock(lines: readonly string[]): { start: number; end: number } | { problem: string } | undefined {
  const start = lines.indexOf(BLOCK_START);
  if (start === -1) {
    return undefined;
  }
  const end = lines.indexOf(BLOCK_END, start + 1);
  return end === -1 ? { problem: `it has the line ${BLOCK_START} but no ${BLOCK_END} after it` } : { start, end };
}

/** Why the script cannot take the block, or undefined when it can. */
function notShScript(text: string, lines: readonly string[]): string | undefined {
  if (text.includes('\0')) {
    return 'it is not a text file';
  }
  const first = lines[0] ?? '';
  if (!first.startsWith('#!')) {
    return 'it does not start with a #! line naming sh, so git would not run it as a sh script';
  }
  return SH_SHEBANG.test(first) ? undefined : `its first line ${first} runs it with another program than sh`;
}

/**
 * The script with the block holding the hook lines it does not call outside the block; unchanged when it calls them
 * all, or holds this very block already. An existing block with other lines is replaced where it stands.
 */
export function withBlock(script: string | undefined, hookLines: readonly HookLine[]): BlockAdd {
  if (script === undefined) {
    const block = blockLines(hookLines);
    return { kind: 'changed', text: joinScript([NEW_SCRIPT_SHEBANG, ...block], '\n', true), lines: hookLines.map((hookLine) => hookLine.line), digest: blockDigest(block), created: true, newlineAdded: false };
  }
  const { eol, lines, endsWithEol } = splitScript(script);
  const problem = notShScript(script, lines);
  if (problem !== undefined) {
    return { kind: 'refused', problem };
  }
  const found = findBlock(lines);
  if (found !== undefined && 'problem' in found) {
    return { kind: 'refused', problem: found.problem };
  }
  const outside = found === undefined ? lines : [...lines.slice(0, found.start), ...lines.slice(found.end + 1)];
  const outsideText = outside.join('\n');
  const needed = hookLines.filter((hookLine) => !callsHookLine(outsideText, hookLine));
  if (needed.length === 0) {
    return { kind: 'unchanged' };
  }
  const block = blockLines(needed);
  const digest = blockDigest(block);
  const neededLines = needed.map((hookLine) => hookLine.line);
  if (found !== undefined) {
    if (blockDigest(lines.slice(found.start, found.end + 1)) === digest) {
      return { kind: 'unchanged' };
    }
    const replaced = [...lines.slice(0, found.start), ...block, ...lines.slice(found.end + 1)];
    return { kind: 'changed', text: joinScript(replaced, eol, endsWithEol), lines: neededLines, digest, created: false, newlineAdded: false };
  }
  // A script of only its #! line gets the block at its end, which needs a line end after it.
  const shebangOnly = lines.length === 1;
  const inserted = [...lines.slice(0, 1), ...block, ...lines.slice(1)];
  return { kind: 'changed', text: joinScript(inserted, eol, endsWithEol || shebangOnly), lines: neededLines, digest, created: false, newlineAdded: shebangOnly && !endsWithEol };
}

/**
 * The script with install's block taken out, as it was before install: absent when it holds no block, edited when the
 * block's lines are no longer the ones install recorded (the person changed them, so they stay).
 */
export function withoutBlock(script: string, recorded: RecordedBlock): BlockRemoval {
  const { eol, lines, endsWithEol } = splitScript(script);
  const found = findBlock(lines);
  if (found === undefined) {
    return { kind: 'absent' };
  }
  if ('problem' in found || blockDigest(lines.slice(found.start, found.end + 1)) !== recorded.digest) {
    return { kind: 'edited' };
  }
  const left = [...lines.slice(0, found.start), ...lines.slice(found.end + 1)];
  if (recorded.created && left.length === 1 && left[0] === NEW_SCRIPT_SHEBANG) {
    return { kind: 'removed', text: undefined };
  }
  const atEnd = found.end === lines.length - 1;
  return { kind: 'removed', text: joinScript(left, eol, endsWithEol && !(atEnd && recorded.newlineAdded)) };
}
