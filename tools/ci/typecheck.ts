/**
 * The repository's typecheck in parts (T8448): one tsc run over the source, the tools and every spec needed about 2 GB,
 * the heap Node gives a process on the macOS runner, and died there at random. The source is checked once and writes its
 * declarations; the tools and each group of specs are checked against those, in a process of their own. Each run's
 * memory is printed and held to a ceiling, so growth shows as a failed check that names the part to split, long before
 * a run dies with no type error to read. Every config names the same rootDir and outDir, the spec ones too though they
 * emit nothing: tsc refuses an import into a project whose output lies elsewhere (TS2878). tsconfig.json still names
 * everything, for editors.
 */

/** The projects under tools/ci/typecheck/, in the order they run: each reads the declarations of those it references. */
export const TYPECHECK_PROJECTS = ['src', 'tools', 'specs-cli', 'specs-src', 'specs-tools'] as const;

/** Where the projects write their declarations: ignored by git, and cleared before each typecheck. */
export const TYPECHECK_OUT = '.tmp/typecheck';

/** The most memory one run may use, in MB: well below the 2 GB heap Node picks on the smallest CI runner. */
export const MEMORY_CEILING_MB = 1400;

/** The config file of a project, from the repository's root. */
export function projectConfig(project: string): string {
  return `tools/ci/typecheck/tsconfig.${project}.json`;
}

/** What one tsc run came to. */
export interface TypecheckRun {
  /** Its exit code; null when a signal ended it. */
  readonly status: number | null;
  /** Its standard output: the type errors, then the lines of `--diagnostics`. */
  readonly stdout: string;
}

/** What a run means for the typecheck: the line to print, and whether it passed. */
export interface TypecheckVerdict {
  readonly ok: boolean;
  readonly line: string;
}

/** The memory tsc's `--diagnostics` names, in MB; undefined when it printed none, as a run that died does. */
export function memoryUsedMb(stdout: string): number | undefined {
  const kilobytes = /^Memory used:\s+(\d+)K\s*$/m.exec(stdout)?.[1];
  return kilobytes === undefined ? undefined : Math.round(Number(kilobytes) / 1024);
}

/** Judges one run: it fails on a type error, on a run that died, on memory it did not name and on memory over the ceiling. */
export function typecheckVerdict(project: string, run: TypecheckRun, ceilingMb: number): TypecheckVerdict {
  const usedMb = memoryUsedMb(run.stdout);
  const used = usedMb === undefined ? 'named no memory' : `used ${usedMb} MB of ${ceilingMb}`;
  if (run.status !== 0) {
    return { ok: false, line: `typecheck ${project}: FAILED, exit ${run.status ?? 'by a signal'}, ${used}` };
  }
  if (usedMb === undefined) {
    return { ok: false, line: `typecheck ${project}: FAILED, tsc ${used}, so its growth cannot be checked` };
  }
  if (usedMb > ceilingMb) {
    return { ok: false, line: `typecheck ${project}: FAILED, ${used}: split ${projectConfig(project)} in two rather than raise the ceiling` };
  }
  return { ok: true, line: `typecheck ${project}: passed, ${used}` };
}
