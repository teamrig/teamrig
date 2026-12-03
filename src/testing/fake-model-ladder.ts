import type { EffortLevel } from '../config/types.ts';
import type { ModelLadder, ModelPlace } from '../ports/host/index.ts';
import type { Band } from '../model-range/band.ts';

/** Families cheapest first, launched by an alias apart from the family name, so a spec can tell the two apart. */
export const FAMILIES = ['small', 'mid', 'large', 'top'] as const;

/** `split` works on mid and plans on large; `span` runs anywhere from small to top; `newcomer` is of no family yet. */
export const SPLIT = 'split';
export const SPAN = 'span';
export const UNPLACED = 'newcomer';

function familyOf(model: string): string | undefined {
  return FAMILIES.find((name) => model === name || model === `${name}-alias`);
}

function placeOf(model: string): ModelPlace | undefined {
  if (model === SPLIT) {
    return { floor: 'mid', ceiling: 'large' };
  }
  if (model === SPAN) {
    return { floor: 'small', ceiling: 'top' };
  }
  const family = familyOf(model);
  return family === undefined ? undefined : { floor: family, ceiling: family };
}

/** small has only low and medium; mid lacks xhigh; the rest the host cannot tell before they run. */
function effortsOf(model: string): readonly string[] | undefined {
  const family = familyOf(model);
  if (family === 'small') {
    return ['low', 'medium'];
  }
  return family === 'mid' ? ['low', 'medium', 'high', 'max'] : undefined;
}

export const LADDER: ModelLadder = {
  families: FAMILIES.map((name, index) => ({ name, rank: index + 1, launchName: `${name}-alias` })),
  placeOf,
  effortsOf,
};

export function band(model: [string, string, string], effort: [EffortLevel, EffortLevel, EffortLevel], pin?: string): Band {
  return {
    model: { lowest: model[0], usual: model[1], highest: model[2], ...(pin === undefined ? {} : { pin }) },
    effort: { lowest: effort[0], usual: effort[1], highest: effort[2] },
  };
}
