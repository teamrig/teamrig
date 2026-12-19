import type { CliRuntime, ExitCode } from '../runtime.ts';

/** Runs `step` with its lines indented under its `teamrig install` step's line. */
export function indentedRun(runtime: CliRuntime, step: (indented: CliRuntime) => Promise<ExitCode>): Promise<ExitCode> {
  const { out } = runtime;
  return step({ ...runtime, out: { stdout: (line) => out.stdout(`  ${line}`), stderr: (line) => out.stderr(line) } });
}
