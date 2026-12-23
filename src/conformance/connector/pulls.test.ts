import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuresOf } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { entryOf, kitProblems } from '../kit.ts';
import { nothingPulls, PULLS_LIES, referencePulls, yesPulls, type PullsLie, type PullsOptions } from './pulls-reference.ts';
import { CODEHOST_PULLS_CONTRACT } from './pulls.ts';

/** The ids of the cases a code host's reads built with `options` fail, in the contract's order. */
async function failedBy(options: PullsOptions = {}): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: CODEHOST_PULLS_CONTRACT, make: () => referencePulls(options) }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id.slice('codehost-pulls.'.length));
}

/** The one case that catches each lie of the reads. */
const CAUGHT: Readonly<Record<PullsLie, readonly string[]>> = {
  hidesDraft: ['lists-an-open-pull'],
  missesFork: ['tells-a-fork'],
  hidesFailedJobs: ['names-a-failed-job'],
  endedAsOpen: ['gives-what-ended-since'],
  ignoresSince: ['leaves-out-what-changed-before'],
  unknownRepoAsEmpty: ['an-unknown-repository-fails'],
  dropsEarlierPath: ['reads-both-paths-of-a-rename'],
  issueAsPull: ['files-of-an-issue-fail'],
  openOnly: ['reads-the-pulls-of-each-branch'],
  dropsBareBranch: ['a-branch-with-no-pull-is-empty'],
  countsForks: ['a-forks-branch-is-not-counted'],
  logHead: ['reads-the-end-of-a-failed-log'],
  heldBackAsFailed: ['a-log-held-back-is-no-failure'],
  unknownJobAsEmpty: ['the-log-of-an-unknown-job-fails'],
};

describe('the code host pulls contract', () => {
  it('passes a code host that reads honestly', async () => {
    assert.deepEqual(await failedBy(), []);
  });

  it('holds both its liars on every feature, with well-named cases', async () => {
    assert.deepEqual(await kitProblems([entryOf(CODEHOST_PULLS_CONTRACT)]), []);
    assert.equal(CODEHOST_PULLS_CONTRACT.liars.includes(yesPulls) && CODEHOST_PULLS_CONTRACT.liars.includes(nothingPulls), true);
  });

  it('names only code host rows of the registry: the news, the changed paths, the branches and the failed log', () => {
    const rows = new Set<string>(featuresOf('connector').map((row) => row.id));
    const named = entryOf(CODEHOST_PULLS_CONTRACT).features;
    assert.deepEqual(
      named.filter((feature) => !rows.has(feature)),
      [],
    );
    assert.deepEqual(named, ['codehost.pull-news', 'codehost.pull-files', 'codehost.branch-pulls', 'codehost.ci-excerpt']);
  });

  for (const lie of PULLS_LIES) {
    it(`catches a code host whose reads lie by ${lie}, by its one case alone`, async () => {
      assert.deepEqual(await failedBy({ lies: [lie] }), CAUGHT[lie]);
    });
  }
});
