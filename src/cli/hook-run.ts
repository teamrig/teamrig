import { refusalAmong, type Refusal } from '../hooks/refusal-of.ts';
import type { ParsedArgs } from './args.ts';
import type { CliRuntime, ProcessExit } from './runtime.ts';

/** A CLI command as the table loads it. */
export type CommandRun = (args: ParsedArgs, runtime: CliRuntime) => Promise<ProcessExit>;

/** What tells the security reviewer of a hook's refusal, given the payload the hook read; it never writes stdout. */
export type RefusalReporter = (runtime: CliRuntime, input: string, refusal: Refusal) => Promise<void>;

/**
 * The longest a refusal's report may add to a hook's run. Claude Code takes a hook's answer when its process ends,
 * and a refusing hook past its timeout in hooks.json (15 s) is a non-blocking error, so the refused call would run:
 * past this the report is dropped and the hook returns, well inside that timeout on a slow host too.
 */
export const REPORT_DEADLINE_MS = 2_500;

/** `work`, settled or dropped at `ms`, whichever comes first; it never rejects. */
async function withinDeadline(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([work.catch(() => undefined), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Loaded only once a hook refused, so a hook that passes, as nearly every call does, never loads the team's inbox code. */
async function reportByTeam(runtime: CliRuntime, input: string, refusal: Refusal): Promise<void> {
  const { reportRefusal } = await import('./hook-refusal-report.ts');
  await reportRefusal(runtime, input, refusal);
}

/** Whether a command is one of the hooks Claude Code runs (`hook <name>`). */
export function isHookCommand(command: string): boolean {
  return command.startsWith('hook ');
}

/**
 * Runs a hook command and, once it printed a refusal of a tool call (refusalOf), reports it through `report`. The hook
 * reads its stdin through a copy kept for the report, and its stdout reaches Claude Code unchanged as it prints it. A
 * report that fails, throws or outlasts `deadlineMs` is dropped: the hook's answer and exit code stand either way.
 */
export async function runHook(
  command: CommandRun,
  args: ParsedArgs,
  runtime: CliRuntime,
  report: RefusalReporter = reportByTeam,
  deadlineMs: number = REPORT_DEADLINE_MS,
): Promise<ProcessExit> {
  let input: Promise<string> | undefined;
  const readStdin = (): Promise<string> => (input ??= runtime.readStdin());
  const printed: string[] = [];
  const out = {
    stdout: (line: string): void => {
      printed.push(line);
      runtime.out.stdout(line);
    },
    stderr: (line: string): void => runtime.out.stderr(line),
  };
  const code = await command(args, { ...runtime, readStdin, out });
  const refusal = refusalAmong(printed);
  if (refusal !== undefined) {
    await withinDeadline(
      readStdin().then((text) => report(runtime, text, refusal)),
      deadlineMs,
    );
  }
  return code;
}
