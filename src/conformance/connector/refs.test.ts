import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuresOf } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { entryOf, kitProblems } from '../kit.ts';
import { nothingRefs, referenceRefs, REFS_LIES, yesRefs, type RefsLie, type RefsOptions } from './refs-reference.ts';
import { REFS_CONTRACT } from './refs.ts';

/** The ids of the cases a connector's names built with `options` fail, in the contract's order. */
async function failedBy(options: RefsOptions = {}): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: REFS_CONTRACT, make: () => referenceRefs(options) }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id.slice('refs.'.length));
}

/** The one case that catches each lie of the names. */
const CAUGHT: Readonly<Record<RefsLie, readonly string[]>> = {
  losesNumber: ['ref-round-trip'],
  losesPlace: ['address-round-trip'],
  anyPrefix: ['other-prefix-unread'],
  noPrefix: ['free-text-unread'],
  itemAsPlace: ['item-is-no-place'],
  namesStrangers: ['stranger-unnamed'],
  onePage: ['page-of-its-item'],
};

describe('the refs contract', () => {
  it('passes a connector that names its items and places honestly', async () => {
    assert.deepEqual(await failedBy(), []);
  });

  it('holds both its liars on every feature, with well-named cases', async () => {
    assert.deepEqual(await kitProblems([entryOf(REFS_CONTRACT)]), []);
    assert.equal(REFS_CONTRACT.liars.includes(yesRefs) && REFS_CONTRACT.liars.includes(nothingRefs), true);
  });

  it('names only the issue import row of the registry', () => {
    const rows = new Set<string>(featuresOf('connector').map((row) => row.id));
    const named = entryOf(REFS_CONTRACT).features;
    assert.deepEqual(
      named.filter((feature) => !rows.has(feature)),
      [],
    );
    assert.deepEqual(named, ['tracker.issue-import']);
  });

  for (const lie of REFS_LIES) {
    it(`catches a connector whose names lie by ${lie}, by its one case alone`, async () => {
      assert.deepEqual(await failedBy({ lies: [lie] }), CAUGHT[lie]);
    });
  }
});
