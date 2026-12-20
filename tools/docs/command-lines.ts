import { HELP, HELP_FLAGS, VERSION } from '../../src/cli/args.ts';
import { COMMAND_FLAGS, COMMAND_SWITCHES } from '../../src/cli/run.ts';
import type { DocFile } from './doc-check.ts';

/**
 * The teamrig command lines a markdown file shows, read the way the CLI reads them, so a docs spec can hold the file to
 * the CLI: every command it names exists, and passes only flags that command takes.
 */

/** `teamrig help` and `teamrig version` are words `runCli` answers before the command table. */
export const HELP_COMMAND = 'help';
export const VERSION_COMMAND = 'version';

const FENCE = /^\s*(`{3,})\s*([\w-]*)/;
const INLINE_COMMAND = /`(teamrig [^`]+)`/g;
const QUOTED = /"[^"]*"/g;

/** How many words a command may take, longest first, as the CLI reads them (args.ts commandOf): `inbox read`, `add`. */
const COMMAND_WORDS: readonly number[] = [3, 2, 1];

/** The flags and switches the CLI accepts for a command, sorted; none for help and version. */
export function codeFlags(command: string): string[] {
  return [...(COMMAND_FLAGS[command] ?? []), ...(COMMAND_SWITCHES[command] ?? [])].sort();
}

export interface CommandLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/** Every teamrig command a file shows: in `sh` blocks, and in inline code in prose. Other blocks are output. */
export function commandLines(doc: DocFile): CommandLine[] {
  const lines: CommandLine[] = [];
  let fence: { readonly marker: string; readonly shell: boolean } | null = null;
  for (const [index, row] of doc.text.split(/\r?\n/).entries()) {
    const opened = FENCE.exec(row);
    const at = { path: doc.path, line: index + 1 };
    if (fence === null) {
      if (opened !== null) {
        fence = { marker: opened[1] ?? '```', shell: opened[2] === 'sh' };
      } else {
        lines.push(...Array.from(row.matchAll(INLINE_COMMAND), (match) => ({ ...at, text: match[1] ?? '' })));
      }
    } else if (opened !== null && (opened[1] ?? '').startsWith(fence.marker) && opened[2] === '') {
      fence = null;
    } else if (fence.shell && !row.trimStart().startsWith('#')) {
      lines.push(...row.split(/&&|\|\||;| \| /).map((part) => ({ ...at, text: part.trim() })));
    }
  }
  return lines.filter(({ text }) => text.startsWith('teamrig '));
}

/** `teamrig <command> --help` or `teamrig inbox -h`: one command's or one group's help, read like `teamrig help`. */
function isCommandHelp(first: string, second: string): boolean {
  return HELP_FLAGS.has(second) && (first === '<command>' || Object.keys(COMMAND_FLAGS).some((name) => name === first || name.startsWith(`${first} `)));
}

/**
 * The command a line runs and the flags it passes, or the reason the CLI would not read it. Words after
 * a bare `--` are the command line `teamrig test` runs, not flags.
 */
export function parseCommand(text: string): { readonly command: string; readonly flags: readonly string[] } | string {
  const words = text.replace(QUOTED, '""').split(/\s+/).slice(1);
  const [first = '', second = ''] = words;
  if (isCommandHelp(first, second)) {
    return { command: HELP_COMMAND, flags: [] };
  }
  const named = COMMAND_WORDS.map((count) => words.slice(0, count)).find((head, index) => head.length === COMMAND_WORDS[index] && Object.hasOwn(COMMAND_FLAGS, head.join(' ')));
  let command: string;
  let rest: readonly string[];
  if (named !== undefined) {
    command = named.join(' ');
    rest = words.slice(named.length);
  } else if (HELP.has(first) || VERSION.has(first)) {
    command = HELP.has(first) ? HELP_COMMAND : VERSION_COMMAND;
    rest = words.slice(1);
  } else {
    return `no command "${first}"`;
  }
  const end = rest.indexOf('--');
  const flags = (end === -1 ? rest : rest.slice(0, end)).filter((word) => word.startsWith('--')).map((word) => word.slice(2).split('=')[0] ?? '');
  return { command, flags };
}

/** Each command line of the files that names a command the CLI lacks, or passes a flag its command does not take. */
export function commandProblems(docs: readonly DocFile[]): string[] {
  return docs.flatMap(commandLines).flatMap(({ path, line, text }) => {
    const parsed = parseCommand(text);
    if (typeof parsed === 'string') {
      return [`${path}:${line} ${text}: ${parsed}`];
    }
    const allowed = codeFlags(parsed.command);
    return parsed.flags.filter((flag) => !allowed.includes(flag)).map((flag) => `${path}:${line} ${text}: teamrig ${parsed.command} takes no --${flag}`);
  });
}
