import { extname } from 'node:path';
import { onLocalDrive } from '../core/local-drive.ts';
import { NODE_CODE, NODE_NO_SCRIPT, NODE_VALUED } from '../core/node-options.ts';
import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { bashDrivePath, resolveDir } from '../push-guard/location.ts';
import type { ShellDialect, ShellWord } from '../push-guard/tokenizer.ts';
import type { ScriptTexts } from './texts.ts';

/** A script file a line starts, as this host holds it: the word that names it, where it was read and its text. */
export interface ScriptRun {
  readonly word: ShellWord;
  readonly path: string;
  readonly text: string;
}

/** A script file a line starts: its word, where it is read from, and whether only a `#!` line shows it is a script. */
interface ScriptEntry {
  readonly word: ShellWord;
  readonly dialect: ShellDialect;
  readonly dir: string | undefined;
  readonly needsShebang: boolean;
}

const NODES: ReadonlySet<string> = new Set(['node', 'tsx', 'ts-node']);
const NODE_STOPS: ReadonlySet<string> = new Set([...NODE_NO_SCRIPT, ...NODE_CODE, '-']);
const PYTHONS: ReadonlySet<string> = new Set(['python', 'python3', 'py']);
const PYTHON_VALUED: ReadonlySet<string> = new Set(['-W', '-X']);
const PYTHON_STOPS: ReadonlySet<string> = new Set(['-c', '-m', '-', '--version', '-V', '--help', '-h']);
const BUN_DENO: ReadonlySet<string> = new Set(['bun', 'deno']);
/** What a script a program word names ends in; a program word with no extension is a script only by its `#!` line. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.py', '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.cmd', '.bat', '.rb', '.pl',
]);

/**
 * The first word of `args` that is no option, skipping each option in `valued` with its value; undefined at an option
 * in `stops`, which runs no script file (inline code the line's own text holds, a module, a test run, stdin).
 */
function firstOperand(args: readonly ShellWord[], valued: ReadonlySet<string>, stops: ReadonlySet<string>): ShellWord | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const text = args[index]?.text ?? '';
    if (stops.has(text) || /^--(?:eval|print)=/.test(text)) {
      return undefined;
    }
    if (text === '--') {
      return args[index + 1];
    }
    if (valued.has(text)) {
      index += 1;
    } else if (!text.startsWith('-') && !text.startsWith('+')) {
      return args[index];
    }
  }
  return undefined;
}

/** The script `bun x.ts`, `bun run x.ts` or `deno run x.ts` runs: the first operand with a script's extension. */
function runnerScript(run: ProgramRun): ShellWord | undefined {
  return run.args.find((arg) => !arg.text.startsWith('-') && SCRIPT_EXTENSIONS.has(extname(arg.text).toLowerCase()));
}

/** The script file a run starts by an interpreter, or as its program when the word is a path to one. */
function scriptEntryOf(run: ProgramRun): ScriptEntry | undefined {
  const byInterpreter = NODES.has(run.name)
    ? firstOperand(run.args, NODE_VALUED, NODE_STOPS)
    : PYTHONS.has(run.name)
      ? firstOperand(run.args, PYTHON_VALUED, PYTHON_STOPS)
      : BUN_DENO.has(run.name)
        ? runnerScript(run)
        : undefined;
  if (byInterpreter !== undefined) {
    return { word: byInterpreter, dialect: run.dialect, dir: run.dir, needsShebang: false };
  }
  const program = run.program.text;
  if (!/[\\/]/.test(program)) {
    return undefined;
  }
  const extension = extname(program).toLowerCase();
  const asProgram = { word: run.program, dialect: run.dialect, dir: run.dir };
  return extension === '' ? { ...asProgram, needsShebang: true } : SCRIPT_EXTENSIONS.has(extension) ? { ...asProgram, needsShebang: false } : undefined;
}

/**
 * The script files a line starts, read through `scripts` (T3038, T813): the entry file each program run hands an
 * interpreter or runs as its program, and each file a shell runs (`bash x.sh`, `pwsh -File x.ps1`). A word only known
 * when the line runs, a relative path from a folder only known then, a path off this host's drives (`onLocalDrive`), a
 * file `scripts` cannot read and a program file with no extension and no `#!` line are left out.
 */
export function scriptsRunBy(runs: Pick<LineRuns, 'programs' | 'files'>, scripts: ScriptTexts, home: string): ScriptRun[] {
  const entries = [
    ...runs.programs.flatMap((run) => scriptEntryOf(run) ?? []),
    ...runs.files.map((run): ScriptEntry => ({ word: run.file, dialect: run.dialect, dir: run.dir, needsShebang: false })),
  ];
  return entries.flatMap((entry) => {
    if (entry.word.dynamic) {
      return [];
    }
    const written = entry.dialect === 'bash' ? bashDrivePath(entry.word.text, home) : entry.word.text;
    const path = resolveDir(entry.dir, written, home);
    if (path === undefined || !onLocalDrive(path)) {
      return [];
    }
    const text = scripts.text(path);
    return text === undefined || (entry.needsShebang && !text.startsWith('#!')) ? [] : [{ word: entry.word, path, text }];
  });
}
