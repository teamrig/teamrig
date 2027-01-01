import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { takeRoot, TOOLS_REPO } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { MEMORY_CEILING_MB, projectConfig, TYPECHECK_OUT, TYPECHECK_PROJECTS, type TypecheckRun, typecheckVerdict } from './typecheck.ts';

const USAGE = 'usage: typecheck-cli.ts [--root <repo>]';

/** Room for the errors of a change that breaks a type used everywhere. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/** One project's tsc, run by this Node in a process of its own, which gives its memory back as it ends. */
function runProject(root: string, project: string): TypecheckRun {
  const tsc = join(TOOLS_REPO, 'node_modules', 'typescript', 'bin', 'tsc');
  const run = spawnSync(process.execPath, [tsc, '-p', projectConfig(project), '--diagnostics'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  if (run.error !== undefined) throw run.error;
  return { status: run.status, stdout: run.stdout };
}

/**
 * Typechecks this repo (or `--root <repo>`) project by project, one at a time so their memory never adds up. A project
 * that fails stops none of the others (tsc writes its declarations all the same), so one run tells every error.
 */
function main(args: readonly string[]): number {
  const { root, rest } = takeRoot(args);
  if (rest.length > 0) throw new Error(`unknown option ${rest.join(' ')} (${USAGE})`);
  rmSync(join(root, TYPECHECK_OUT), { recursive: true, force: true });
  let failed = 0;
  for (const project of TYPECHECK_PROJECTS) {
    const run = runProject(root, project);
    const verdict = typecheckVerdict(project, run, MEMORY_CEILING_MB);
    if (!verdict.ok) {
      failed += 1;
      console.log(run.stdout.trimEnd());
    }
    console.log(verdict.line);
  }
  return failed > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('typecheck', () => Promise.resolve(main(process.argv.slice(2))), (line) => console.error(line));
