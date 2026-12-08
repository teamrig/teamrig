import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EFFORT_LEVELS, type EffortLevel } from '../config/types.ts';
import { FAMILIES, LADDER, SPAN, SPLIT, UNPLACED, band } from '../testing/fake-model-ladder.ts';
import type { Band } from './band.ts';
import { clampLaunch, type LaunchOrigin } from './clamp.ts';

const rank = (family: string): number => FAMILIES.findIndex((name) => name === family);
const effortRank = (level: EffortLevel): number => EFFORT_LEVELS.indexOf(level);

/** Every band on the fake ladder: each ordered model triple with each ordered effort triple. */
function everyBand(): readonly Band[] {
  const bands: Band[] = [];
  for (const lowest of FAMILIES) {
    for (const usual of FAMILIES.filter((name) => rank(name) >= rank(lowest))) {
      for (const highest of FAMILIES.filter((name) => rank(name) >= rank(usual))) {
        for (const low of EFFORT_LEVELS) {
          for (const mid of EFFORT_LEVELS.filter((level) => effortRank(level) >= effortRank(low))) {
            for (const high of EFFORT_LEVELS.filter((level) => effortRank(level) >= effortRank(mid))) {
              bands.push(band([lowest, usual, highest], [low, mid, high]));
            }
          }
        }
      }
    }
  }
  return bands;
}

const WANTED_MODELS = [undefined, ...FAMILIES.map((name) => `${name}-alias`), SPLIT, SPAN, UNPLACED];
const WANTED_EFFORTS = [undefined, ...EFFORT_LEVELS];
const ORIGINS: readonly LaunchOrigin[] = ['automatic', 'explicit'];

function inside(launchBand: Band, model: string): boolean {
  const place = LADDER.placeOf(model);
  return place !== undefined && rank(place.floor) >= rank(launchBand.model.lowest) && rank(place.ceiling) <= rank(launchBand.model.highest);
}

function each(check: (launchBand: Band, model: string | undefined, effort: EffortLevel | undefined, origin: LaunchOrigin) => void): void {
  for (const launchBand of everyBand()) {
    for (const model of WANTED_MODELS) {
      for (const effort of WANTED_EFFORTS) {
        for (const origin of ORIGINS) {
          check(launchBand, model, effort, origin);
        }
      }
    }
  }
}

describe('clampLaunch, over every band and ask on a four-family ladder', () => {
  it('never launches below the floor or above the ceiling, of the model or the effort', () => {
    each((launchBand, model, effort, origin) => {
      const answer = clampLaunch(launchBand, LADDER, { model, effort }, origin);
      if (!answer.ok) {
        return;
      }
      assert.ok(answer.model !== undefined && inside(launchBand, answer.model), `${answer.model} outside ${JSON.stringify(launchBand.model)}`);
      assert.ok(effortRank(answer.effort) >= effortRank(launchBand.effort.lowest) && effortRank(answer.effort) <= effortRank(launchBand.effort.highest));
      const levels = LADDER.effortsOf(answer.model);
      assert.ok(levels === undefined || levels.includes(answer.effort), `${answer.model} has no ${answer.effort}`);
    });
  });

  it('always refuses a model of no family, on every path', () => {
    each((launchBand, _model, effort, origin) => {
      const answer = clampLaunch(launchBand, LADDER, { model: UNPLACED, effort }, origin);
      assert.deepEqual(answer, { ok: false, problem: 'newcomer is of no model family teamrig knows, so no model range holds it' });
    });
  });

  it('keeps an explicit ask inside the band as it is, and refuses one outside', () => {
    each((launchBand, model, effort, origin) => {
      if (origin !== 'explicit' || model === UNPLACED) {
        return;
      }
      const answer = clampLaunch(launchBand, LADDER, { model, effort }, origin);
      const modelInside = model === undefined || inside(launchBand, model);
      const asked = effort ?? launchBand.effort.usual;
      const effortInside = effortRank(asked) >= effortRank(launchBand.effort.lowest) && effortRank(asked) <= effortRank(launchBand.effort.highest);
      if (!modelInside || !effortInside) {
        assert.equal(answer.ok, false);
        return;
      }
      if (answer.ok) {
        assert.equal(answer.model, model ?? `${launchBand.model.usual}-alias`);
      }
    });
  });

  it('moves an automatic ask inside, refusing only a model that has no effort level in the band', () => {
    each((launchBand, model, effort, origin) => {
      if (origin !== 'automatic' || model === UNPLACED) {
        return;
      }
      const answer = clampLaunch(launchBand, LADDER, { model, effort }, origin);
      if (answer.ok) {
        return;
      }
      const launched = /^(\S+) runs effort /.exec(answer.problem)?.[1];
      assert.ok(launched !== undefined && inside(launchBand, launched), answer.problem);
      const levels = LADDER.effortsOf(launched) ?? [];
      const reachable = EFFORT_LEVELS.filter(
        (level) => levels.includes(level) && effortRank(level) >= effortRank(launchBand.effort.lowest) && effortRank(level) <= effortRank(launchBand.effort.highest),
      );
      assert.deepEqual(reachable, [], answer.problem);
    });
  });
});

describe('clampLaunch, by case', () => {
  const opusOnly = band(['large', 'large', 'large'], ['medium', 'xhigh', 'max']);

  it('launches the usual family by its launch name, at the usual effort, when nothing is asked', () => {
    assert.deepEqual(clampLaunch(opusOnly, LADDER, {}, 'automatic'), { ok: true, model: 'large-alias', effort: 'xhigh', moved: [] });
  });

  it('launches the pin when nothing is asked', () => {
    const pinned = band(['large', 'large', 'large'], ['medium', 'xhigh', 'max'], 'large-1');
    const answer = clampLaunch(pinned, LADDER, {}, 'automatic');
    assert.ok(answer.ok);
    assert.equal(answer.model, 'large-1');
  });

  it('moves an automatic ask below the floor up to the lowest end, and above the ceiling down to the highest', () => {
    const wide = band(['mid', 'mid', 'large'], ['medium', 'high', 'xhigh']);
    assert.deepEqual(clampLaunch(wide, LADDER, { model: 'small-alias', effort: 'low' }, 'automatic'), {
      ok: true,
      model: 'mid-alias',
      effort: 'medium',
      moved: ['model small-alias moved to mid-alias, inside mid to large', 'effort low moved to medium, inside medium to xhigh'],
    });
    assert.deepEqual(clampLaunch(wide, LADDER, { model: 'top-alias', effort: 'max' }, 'automatic'), {
      ok: true,
      model: 'large-alias',
      effort: 'xhigh',
      moved: ['model top-alias moved to large-alias, inside mid to large', 'effort max moved to xhigh, inside medium to xhigh'],
    });
  });

  it('counts a name that runs on two families as its cheaper one against the floor and its dearer one against the ceiling', () => {
    const midOnly = band(['mid', 'mid', 'mid'], ['low', 'medium', 'max']);
    const largeOnly = band(['large', 'large', 'large'], ['low', 'medium', 'max']);
    assert.deepEqual(clampLaunch(midOnly, LADDER, { model: SPLIT }, 'explicit'), { ok: false, problem: 'split is outside the model range mid to mid' });
    assert.deepEqual(clampLaunch(largeOnly, LADDER, { model: SPLIT }, 'explicit'), { ok: false, problem: 'split is outside the model range large to large' });
    assert.equal(clampLaunch(band(['mid', 'mid', 'large'], ['low', 'medium', 'max']), LADDER, { model: SPLIT }, 'explicit').ok, true);
  });

  it('moves a two-family name under the floor to the lowest end, and one spanning past both ends to the usual', () => {
    const below = clampLaunch(band(['large', 'large', 'top'], ['low', 'medium', 'max']), LADDER, { model: SPLIT }, 'automatic');
    assert.ok(below.ok);
    assert.equal(below.model, 'large-alias');
    const across = clampLaunch(band(['mid', 'large', 'large'], ['low', 'medium', 'max']), LADDER, { model: SPAN }, 'automatic');
    assert.ok(across.ok);
    assert.deepEqual([across.model, across.moved], ['large-alias', ['model span moved to large-alias, inside mid to large']]);
  });

  it('runs a model that lacks the asked level at the highest it has below, and refuses it when that falls under the floor', () => {
    const atLeastXhigh = band(['mid', 'mid', 'mid'], ['xhigh', 'xhigh', 'max']);
    assert.deepEqual(clampLaunch(band(['mid', 'mid', 'mid'], ['high', 'xhigh', 'max']), LADDER, {}, 'automatic'), {
      ok: true,
      model: 'mid-alias',
      effort: 'high',
      moved: ['mid-alias has no effort xhigh, so it runs at high'],
    });
    assert.deepEqual(clampLaunch(atLeastXhigh, LADDER, { effort: 'xhigh' }, 'explicit'), { ok: false, problem: 'mid-alias runs effort xhigh at high, below the effort range xhigh to max' });
    assert.deepEqual(clampLaunch(atLeastXhigh, LADDER, {}, 'automatic'), {
      ok: true,
      model: 'mid-alias',
      effort: 'max',
      moved: ['mid-alias has no effort xhigh, so it runs at max'],
    });
  });

  it('refuses a model with no effort level in the band even on an automatic path', () => {
    assert.deepEqual(clampLaunch(band(['small', 'small', 'small'], ['high', 'high', 'max']), LADDER, {}, 'automatic'), {
      ok: false,
      problem: 'small-alias runs effort high at medium, below the effort range high to max',
    });
  });

  it('passes the model through and bounds only the effort with no ladder', () => {
    assert.deepEqual(clampLaunch(opusOnly, undefined, { model: UNPLACED, effort: 'low' }, 'automatic'), {
      ok: true,
      model: UNPLACED,
      effort: 'medium',
      moved: ['effort low moved to medium, inside medium to max'],
    });
    assert.deepEqual(clampLaunch(opusOnly, undefined, {}, 'automatic'), { ok: true, model: undefined, effort: 'xhigh', moved: [] });
    assert.deepEqual(clampLaunch(opusOnly, undefined, { effort: 'low' }, 'explicit'), { ok: false, problem: 'effort low is outside the effort range medium to max' });
  });
});
