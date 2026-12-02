import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuresOf } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { entryOf, kitProblems } from '../kit.ts';
import { LIST_LIES, nothingList, referenceList, yesList, type ListLie, type ListOptions } from './import-list-reference.ts';
import { IMPORT_LIST_CONTRACT } from './import-list.ts';

/** The ids of the cases a tracker's list built with `options` fails, in the contract's order. */
async function failedBy(options: ListOptions = {}): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: IMPORT_LIST_CONTRACT, make: () => referenceList(options) }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id.slice('import-list.'.length));
}

/** The one case that catches each lie of the list. */
const CAUGHT: Readonly<Record<ListLie, readonly string[]>> = {
  dropsLabels: ['lists-open-issues'],
  staleState: ['lists-lately-closed'],
  keepsOldClosed: ['lists-lately-closed'],
  onePage: ['lists-every-page'],
  twice: ['lists-every-page'],
  missingAsEmpty: ['missing-place-fails'],
  dropsHeld: ['scope-keeps-held-and-in-scope'],
};

describe('the import list contract', () => {
  it('passes a tracker that lists honestly', async () => {
    assert.deepEqual(await failedBy(), []);
  });

  it('holds both its liars on every feature, with well-named cases', async () => {
    assert.deepEqual(await kitProblems([entryOf(IMPORT_LIST_CONTRACT)]), []);
    assert.equal(IMPORT_LIST_CONTRACT.liars.includes(yesList) && IMPORT_LIST_CONTRACT.liars.includes(nothingList), true);
  });

  it('names only the issue import row of the registry', () => {
    const rows = new Set<string>(featuresOf('connector').map((row) => row.id));
    const named = entryOf(IMPORT_LIST_CONTRACT).features;
    assert.deepEqual(
      named.filter((feature) => !rows.has(feature)),
      [],
    );
    assert.deepEqual(named, ['tracker.issue-import']);
  });

  for (const lie of LIST_LIES) {
    it(`catches a tracker whose list lies by ${lie}, by its one case alone`, async () => {
      assert.deepEqual(await failedBy({ lies: [lie] }), CAUGHT[lie]);
    });
  }
});
