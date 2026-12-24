import { readFile } from 'node:fs/promises';
import { runGit } from '../../src/core/git-run.ts';
import { runMain } from '../lib/run-main.ts';
import { runRangeCheck, type RangeCheck, type RangeCheckDeps } from './range-check.ts';

/** Runs `check` as this process's command `name`, on the repository it was started in; returns the exit code. */
export function rangeCheckMain(name: string, check: RangeCheck): Promise<number> {
  const deps: RangeCheckDeps = {
    dir: process.cwd(),
    env: process.env,
    readText: (path) => readFile(path, 'utf8'),
    git: runGit,
    out: (line) => console.log(line),
  };
  return runMain(name, () => runRangeCheck(process.argv.slice(2), check, deps), (line) => console.error(line));
}
