import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LADDER, SPLIT, UNPLACED, band } from '../testing/fake-model-ladder.ts';
import { resolveBand, type BandPlace, type RangeRule } from './band.ts';

const FALLBACK = band(['large', 'large', 'large'], ['medium', 'xhigh', 'max']);
const PLACE: BandPlace = { project: 'shop', area: 'api', kind: 'research' };

function resolved(rules: readonly RangeRule[], place: BandPlace = PLACE) {
  const answer = resolveBand(rules, place, FALLBACK, LADDER);
  assert.ok(answer.ok, answer.ok ? '' : answer.problem);
  return answer.band;
}

function problemOf(rules: readonly RangeRule[]): string {
  const answer = resolveBand(rules, PLACE, FALLBACK, LADDER);
  assert.ok(!answer.ok, 'the band was not refused');
  return answer.problem;
}

describe('resolveBand', () => {
  it("takes teamrig's default when no rule holds", () => {
    assert.deepEqual(resolved([]), FALLBACK);
  });

  it('takes each end from the narrowest rule that sets it, in order area+kind, area, project+kind, project, user+kind, user', () => {
    const rules: RangeRule[] = [
      { scope: 'user', model: { lowest: 'small', usual: 'small', highest: 'top' }, effort: { lowest: 'low' } },
      { scope: 'user', kind: 'research', model: { highest: 'large' } },
      { scope: 'project', target: 'shop', model: { usual: 'mid' } },
      { scope: 'project', target: 'shop', kind: 'research', effort: { usual: 'high' } },
      { scope: 'area', target: 'api', effort: { highest: 'xhigh' } },
      { scope: 'area', target: 'api', kind: 'research', model: { lowest: 'mid' } },
    ];
    assert.deepEqual(resolved(rules), band(['mid', 'mid', 'large'], ['low', 'high', 'xhigh']));
  });

  it('names where each end came from, so a shown band says which rule to change', () => {
    const answer = resolveBand(
      [
        { scope: 'user', model: { lowest: 'mid' }, effort: { lowest: 'low' } },
        { scope: 'area', target: 'api', kind: 'research', model: { pin: SPLIT }, effort: { highest: 'xhigh' } },
      ],
      PLACE,
      FALLBACK,
      LADDER,
    );
    assert.ok(answer.ok);
    assert.deepEqual(answer.from, {
      model: { lowest: 'your general rule', usual: "teamrig's default", highest: "teamrig's default", pin: 'area api, research work' },
      effort: { lowest: 'your general rule', usual: "teamrig's default", highest: 'area api, research work' },
    });
    const unpinned = resolveBand([], PLACE, FALLBACK, LADDER);
    assert.ok(unpinned.ok);
    assert.equal(unpinned.from.model.pin, undefined, 'no pin, no source for one');
  });

  it('skips the rules of another area, project or kind', () => {
    const rules: RangeRule[] = [
      { scope: 'area', target: 'web', model: { lowest: 'top', usual: 'top', highest: 'top' } },
      { scope: 'project', target: 'blog', model: { lowest: 'top', usual: 'top', highest: 'top' } },
      { scope: 'user', kind: 'lookup', model: { lowest: 'small', usual: 'small', highest: 'small' } },
    ];
    assert.deepEqual(resolved(rules), FALLBACK);
  });

  it('lets a narrower rule widen a broader one', () => {
    const rules: RangeRule[] = [
      { scope: 'user', model: { lowest: 'large', usual: 'large', highest: 'large' } },
      { scope: 'project', target: 'shop', model: { lowest: 'mid' } },
    ];
    assert.equal(resolved(rules).model.lowest, 'mid');
  });

  it('refuses an empty model band, naming both ends and where each came from', () => {
    const problem = problemOf([
      { scope: 'user', model: { highest: 'mid', usual: 'mid' } },
      { scope: 'project', target: 'shop', model: { lowest: 'large' } },
    ]);
    assert.equal(problem, 'the model range is empty: its lowest large (from project shop) is above its usual mid (from your general rule)');
  });

  it('refuses an empty effort band', () => {
    const problem = problemOf([{ scope: 'area', target: 'api', kind: 'research', effort: { highest: 'high' } }]);
    assert.match(problem, /^the effort range is empty: its usual xhigh \(from teamrig's default\) is above its highest high \(from area api, research work\)$/);
  });

  it('refuses an end that is no family on the ladder', () => {
    assert.match(problemOf([{ scope: 'user', model: { lowest: UNPLACED } }]), /lowest newcomer \(from your general rule\) is no model family teamrig knows: small, mid, large, top$/);
  });

  it('keeps a pin inside the band and refuses one outside or unplaced', () => {
    assert.equal(resolved([{ scope: 'user', model: { lowest: 'mid', highest: 'large', pin: SPLIT } }]).model.pin, SPLIT);
    assert.match(problemOf([{ scope: 'user', model: { pin: 'top-alias' } }]), /pinned model top-alias \(from your general rule\) is outside the model range large to large/);
    assert.match(problemOf([{ scope: 'user', model: { pin: UNPLACED } }]), /pinned model newcomer \(from your general rule\) is of no model family/);
  });

  it('takes the fallback pin when no rule pins', () => {
    const answer = resolveBand([], PLACE, band(['large', 'large', 'large'], ['medium', 'xhigh', 'max'], 'large-alias'), LADDER);
    assert.ok(answer.ok);
    assert.equal(answer.band.model.pin, 'large-alias');
  });

  it('leaves the model ends unchecked with no ladder, where the range bounds the effort only', () => {
    const answer = resolveBand([{ scope: 'user', model: { lowest: UNPLACED } }], PLACE, FALLBACK);
    assert.ok(answer.ok);
    assert.equal(answer.band.model.lowest, UNPLACED);
  });
});
