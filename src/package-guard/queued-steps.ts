import { afterOptions, wordsOf, type ProgramRun } from './programs.ts';
import { NPM_VALUED } from './runners.ts';

/**
 * The steps a command line runs that belong in `teamrig queue`: a test suite or a build, which starve the host when
 * parallel sessions run them at once. The budget's miss count reads them here.
 */

export type QueuedStep = 'test' | 'build';

/** Programs that run a test suite or a build themselves. */
const STEP_PROGRAMS: ReadonlyMap<string, QueuedStep> = new Map([
  ['tsc', 'build'],
  ['jest', 'test'],
  ['vitest', 'test'],
]);
/** Package scripts that run a test suite: `npm test`, `npm run test:cli`, `pnpm verify`. */
const TEST_SCRIPT = /^(?:test|t|tst|verify|check|coverage)(?::\S*)?$/;
/** Package scripts that run a build: `npm run build`, `pnpm typecheck`, `yarn lint`. */
const BUILD_SCRIPT = /^(?:build|typecheck|lint)(?::\S*)?$/;
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn']);

function scriptStep(script: string | undefined): QueuedStep | undefined {
  if (TEST_SCRIPT.test(script ?? '')) {
    return 'test';
  }
  return BUILD_SCRIPT.test(script ?? '') ? 'build' : undefined;
}

/**
 * The step a run is: `npm test`, `node --test`, `vitest run` test; `npm run build`, `tsc` build; else undefined. A package
 * runner is none itself: what it starts (`npx vitest`) is a run of its own, as the run collector reads it.
 */
export function queuedStepOf(run: ProgramRun): QueuedStep | undefined {
  const words = wordsOf(run);
  const program = STEP_PROGRAMS.get(run.name);
  if (program !== undefined) {
    return program;
  }
  if (run.name === 'node') {
    return words.includes('--test') ? 'test' : undefined;
  }
  if (!PACKAGE_MANAGERS.has(run.name)) {
    return undefined;
  }
  const [command, script] = afterOptions(words, NPM_VALUED);
  return scriptStep(command === 'run' || command === 'run-script' ? script : command);
}
