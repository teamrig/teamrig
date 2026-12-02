import { appendFile, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { createGit } from '../lib/git.ts';
import { runMain } from '../lib/run-main.ts';
import { classifyChange, describeChange, testSystems } from './change-kind.ts';
import { ghCli } from './every-check.ts';
import { githubEventFromEnv, revisionsFromGithubEvent, type Revisions } from './github-range.ts';
import { DEFAULT_BASE } from './local-checks.ts';
import { macosCall } from './rebase-only.ts';

/**
 * Prints the kind of the change (change-kind.ts): with `--github`, the CI run's from its event, written as `kind=<kind>`
 * and `systems=<JSON list of test runners>` to the step output file GITHUB_OUTPUT names, for ci.yml's later jobs to
 * read, macOS left out of a pull request push that only rebased (rebase-only.ts, which reads GitHub with GH_TOKEN);
 * else `--base` (origin/main)...HEAD's.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      github: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const event = values.github ? await githubEventFromEnv(process.env, (path) => readFile(path, 'utf8')) : null;
  const ends: Revisions = event === null ? { base: values.base ?? DEFAULT_BASE, head: 'HEAD' } : revisionsFromGithubEvent(event.name, event.payload, event.headSha);
  const output = process.env['GITHUB_OUTPUT'];
  if (values.github && !output) throw new Error('--github needs GITHUB_OUTPUT, the step output file');
  const git = createGit(process.cwd());
  const report = await classifyChange(git, ends);
  console.log(describeChange(report, ends));
  if (event === null || !output) return EXIT_CLEAN;
  // Only a code change has a macOS leg to keep or leave out.
  let skipMacos = false;
  if (report.kind === 'code') {
    const macos = await macosCall(event, git, ghCli());
    console.log(`change-kind: macOS leg ${macos.skip ? 'left out' : 'kept'}: ${macos.why}`);
    skipMacos = macos.skip;
  }
  await appendFile(output, `kind=${report.kind}\nsystems=${JSON.stringify(testSystems(report.kind, skipMacos))}\n`);
  return EXIT_CLEAN;
}

process.exitCode = await runMain('change-kind', main, (line) => console.error(line));
