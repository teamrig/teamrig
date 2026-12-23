import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuresOf } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { entryOf, kitProblems } from '../kit.ts';
import { LANDING_LIES, nothingLanding, referenceLanding, yesLanding, type LandingLie, type LandingOptions } from './landing-reference.ts';
import { CODEHOST_LANDING_CONTRACT } from './landing.ts';

/** The ids of the cases a landing built with `options` fails, in the contract's order. */
async function failedBy(options: LandingOptions = {}): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: CODEHOST_LANDING_CONTRACT, make: () => referenceLanding(options) }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id.slice('codehost-landing.'.length));
}

/** The one case that catches each lie of a landing. */
const CAUGHT: Readonly<Record<LandingLie, readonly string[]>> = {
  hidesConflicts: ['reads-where-a-pull-stands'],
  failingAsPending: ['tells-failing-checks'],
  endedAsOpen: ['tells-an-ended-pull'],
  issueAsPull: ['an-issue-is-missing'],
  newestFirst: ['reads-the-commits-oldest-first'],
  dropsEarlierPath: ['reads-both-paths-of-a-rename'],
  hidesMerges: ['tells-a-merge-commit'],
  unknownHeadAsEmpty: ['an-unknown-head-is-missing'],
  approvalLands: ['approves-without-landing'],
  approvesCurrentHead: ['an-approval-stays-at-its-head'],
  saysMergedOnly: ['merges-with-no-queue'],
  mergesPastQueue: ['enqueues-with-a-queue'],
  mergesMovedHead: ['a-moved-head-is-not-merged'],
  queuesMovedHead: ['a-moved-head-is-not-queued'],
};

describe('the code host landing contract', () => {
  it('passes a code host that lands honestly', async () => {
    assert.deepEqual(await failedBy(), []);
  });

  it('holds both its liars on its feature, with well-named cases', async () => {
    assert.deepEqual(await kitProblems([entryOf(CODEHOST_LANDING_CONTRACT)]), []);
    assert.equal(CODEHOST_LANDING_CONTRACT.liars.includes(yesLanding) && CODEHOST_LANDING_CONTRACT.liars.includes(nothingLanding), true);
  });

  it('names the landing row of the registry alone', () => {
    const rows = new Set<string>(featuresOf('connector').map((row) => row.id));
    const named = entryOf(CODEHOST_LANDING_CONTRACT).features;
    assert.deepEqual(named, ['codehost.pr-land']);
    assert.equal(named.every((feature) => rows.has(feature)), true);
  });

  for (const lie of LANDING_LIES) {
    it(`catches a landing that lies by ${lie}, by its one case alone`, async () => {
      assert.deepEqual(await failedBy({ lies: [lie] }), CAUGHT[lie]);
    });
  }
});
