import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { rangeFromGithubEnv } from '../ci/github-range.ts';
import { EXIT_USAGE } from '../lib/exit.ts';
import { createGitFeed } from '../lib/git-objects.ts';
import { createGit } from '../lib/git.ts';
import { runMain } from '../lib/run-main.ts';
import { scrubPushed } from './pushed.ts';
import { runScrub, type ScrubDeps } from './run.ts';

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      staged: { type: 'boolean', default: false },
      tree: { type: 'boolean', default: false },
      message: { type: 'string' },
      range: { type: 'string' },
      github: { type: 'boolean', default: false },
      denylist: { type: 'string' },
      pushed: { type: 'string' },
      remote: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  const deps: ScrubDeps = { git: createGit(process.cwd()), readFile: (path) => readFile(path), out: (line) => console.log(line) };
  const { pushed, remote } = values;
  if (pushed !== undefined || remote !== undefined) {
    const others = values.staged || values.tree || values.github || values.message !== undefined || values.range !== undefined;
    if (pushed === undefined || remote === undefined || others) {
      console.error('scrub: --pushed <commit> and --remote <name> go together, and with no other scan');
      return EXIT_USAGE;
    }
    return scrubPushed({ tip: pushed, remote, denylistPath: values.denylist }, { ...deps, feed: createGitFeed(process.cwd()) });
  }
  const range = values.github
    ? await rangeFromGithubEnv(process.env, (path) => readFile(path, 'utf8'))
    : values.range;
  return runScrub(
    {
      staged: values.staged,
      tree: values.tree,
      messageFile: values.message,
      range,
      denylistPath: values.denylist,
    },
    deps,
  );
}

process.exitCode = await runMain('scrub', main, (line) => console.error(line));
