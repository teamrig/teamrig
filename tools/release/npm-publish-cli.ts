import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { nodeFiles } from '../../src/core/files.ts';
import { realSleep } from '../../src/core/lock.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import { EXIT_USAGE } from '../lib/exit.ts';
import { runMain } from '../lib/run-main.ts';
import { publishToNpm, reportOf } from './npm-publish.ts';

/** One npm, gh or git run's time limit: a publish uploads one small tarball, an attestation check reads a bundle. */
const RUN_LIMIT_MS = 300_000;

/**
 * Run by .github/workflows/release-promote.yml's `npm` job from main's checkout, with the stable release branch
 * checked out apart as data (npm-publish.ts). npm, gh and git are the runner's own, the ones setup-node and the image
 * put on PATH; the job installs nothing. npm runs from a fresh scratch folder, so no checkout's .npmrc is in its reach.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      main: { type: 'string', default: '.' },
      stable: { type: 'string' },
      npm: { type: 'string', default: 'npm' },
      gh: { type: 'string', default: 'gh' },
      git: { type: 'string', default: 'git' },
      'dry-run': { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.stable === undefined) {
    console.log('npm-publish: pass --stable <checkout of the release branch> [--main <checkout of main>] [--dry-run]');
    return EXIT_USAGE;
  }
  const [mainRoot, stableRoot] = [resolve(values.main), resolve(values.stable)];
  const scratch = mkdtempSync(join(tmpdir(), 'teamrig-npm-'));
  process.chdir(scratch);
  const ports = {
    run: nodeProgramRunner(RUN_LIMIT_MS),
    npm: values.npm,
    gh: values.gh,
    git: values.git,
    files: nodeFiles(realSleep),
    wait: realSleep,
    print: (line: string) => console.log(line),
  };
  const report = reportOf(await publishToNpm(ports, { mainRoot, stableRoot, scratch, dryRun: values['dry-run'] }));
  console.log(report.line);
  return report.code;
}

process.exitCode = await runMain('npm-publish', main, console.error);
