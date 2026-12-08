import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { nodeFiles } from '../../src/core/files.ts';
import { realSleep } from '../../src/core/lock.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import { runMain } from '../lib/run-main.ts';
import { reportOf, watchNpm, type FetchedText } from './npm-watch.ts';

/** One npm, gh, git or tar run's time limit: a pack downloads one small tarball, an attestation check reads a bundle. */
const RUN_LIMIT_MS = 300_000;

/** One registry read's time limit. */
const FETCH_LIMIT_MS = 60_000;

async function fetchText(url: string): Promise<FetchedText> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(FETCH_LIMIT_MS) });
  return { status: answer.status, text: await answer.text() };
}

/**
 * Run by .github/workflows/release-promote.yml's `npm-watch` job from main's checkout, which holds the release tags
 * (npm-watch.ts). npm, gh, git and tar are the runner's own; the job installs nothing and holds no publish
 * credential. npm runs from a fresh scratch folder, so no checkout's .npmrc is in its reach.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: '.' },
      npm: { type: 'string', default: 'npm' },
      gh: { type: 'string', default: 'gh' },
      git: { type: 'string', default: 'git' },
      tar: { type: 'string', default: 'tar' },
    },
    strict: true,
    allowPositionals: false,
  });
  const repoRoot = resolve(values.repo);
  const scratch = mkdtempSync(join(tmpdir(), 'teamrig-npm-watch-'));
  process.chdir(scratch);
  const ports = {
    run: nodeProgramRunner(RUN_LIMIT_MS),
    npm: values.npm,
    gh: values.gh,
    git: values.git,
    tar: values.tar,
    fetchText,
    files: nodeFiles(realSleep),
    print: console.log,
  };
  const report = reportOf(await watchNpm(ports, { repoRoot, scratch, now: new Date() }));
  for (const line of report.lines) console.log(line);
  return report.code;
}

process.exitCode = await runMain('npm-watch', main, console.error);
