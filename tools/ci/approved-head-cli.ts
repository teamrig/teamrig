import { runMain } from '../lib/run-main.ts';
import { checkApprovedHead, ghPullReads, queueRunFromEnv } from './approved-head.ts';
import { ghCli } from './every-check.ts';

/** Usage: approved-head-cli.ts, in a GitHub Actions run (GITHUB_EVENT_NAME, GITHUB_REPOSITORY, a merge group's HEAD_REF, GH_TOKEN). */
process.exitCode = await runMain(
  'approved-head',
  async () => {
    const repo = process.env['GITHUB_REPOSITORY'];
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new Error('needs GITHUB_REPOSITORY (owner/name)');
    }
    return checkApprovedHead(queueRunFromEnv(process.env), ghPullReads(ghCli(), repo), console.log);
  },
  console.error,
);
