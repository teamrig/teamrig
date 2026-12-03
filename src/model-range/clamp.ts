import { EFFORT_LEVELS, type EffortLevel } from '../config/types.ts';
import type { ModelLadder } from '../ports/host/index.ts';
import type { Band } from './band.ts';

/**
 * Who asked for the launch: `automatic` is a path teamrig chose for (restore, refresh, a hire's default), which a
 * band moves inside; `explicit` is a person's ask (a flag, a launch setting), which a band refuses instead of hiding.
 */
export type LaunchOrigin = 'automatic' | 'explicit';

/** What the launch asked for; a part left out or undefined takes the band's usual. */
export interface WantedLaunch {
  readonly model?: string | undefined;
  readonly effort?: EffortLevel | undefined;
}

export type ClampAnswer =
  | {
      readonly ok: true;
      /** The model to launch; undefined only on a host with no ladder, where the ask passes through. */
      readonly model: string | undefined;
      /** The effort the model runs at. */
      readonly effort: EffortLevel;
      /** Each move the band made, in words, for the log; empty when the ask was kept. */
      readonly moved: readonly string[];
    }
  | { readonly ok: false; readonly problem: string };

type Side = 'inside' | 'below' | 'above' | 'across';

function sideOf(low: boolean, high: boolean): Side {
  if (low && high) {
    return 'across';
  }
  if (low) {
    return 'below';
  }
  return high ? 'above' : 'inside';
}

function rankOf(ladder: ModelLadder, family: string): number | undefined {
  return ladder.families.find(({ name }) => name === family)?.rank;
}

function launchNameOf(ladder: ModelLadder, family: string): string {
  return ladder.families.find(({ name }) => name === family)?.launchName ?? family;
}

type ModelAnswer = { readonly ok: true; readonly model: string | undefined; readonly moved?: string } | { readonly ok: false; readonly problem: string };

function clampModel(band: Band, ladder: ModelLadder, wanted: string | undefined, origin: LaunchOrigin): ModelAnswer {
  const usual = band.model.pin ?? launchNameOf(ladder, band.model.usual);
  if (wanted === undefined) {
    return { ok: true, model: usual };
  }
  const place = ladder.placeOf(wanted);
  const floor = place === undefined ? undefined : rankOf(ladder, place.floor);
  const ceiling = place === undefined ? undefined : rankOf(ladder, place.ceiling);
  const lowest = rankOf(ladder, band.model.lowest);
  const highest = rankOf(ladder, band.model.highest);
  if (floor === undefined || ceiling === undefined || lowest === undefined || highest === undefined) {
    return { ok: false, problem: `${wanted} is of no model family teamrig knows, so no model range holds it` };
  }
  const side = sideOf(floor < lowest, ceiling > highest);
  if (side === 'inside') {
    return { ok: true, model: wanted };
  }
  const range = `${band.model.lowest} to ${band.model.highest}`;
  if (origin === 'explicit') {
    return { ok: false, problem: `${wanted} is outside the model range ${range}` };
  }
  const model = side === 'below' ? launchNameOf(ladder, band.model.lowest) : side === 'above' ? launchNameOf(ladder, band.model.highest) : usual;
  return { ok: true, model, moved: `model ${wanted} moved to ${model}, inside ${range}` };
}

function effortRank(level: EffortLevel): number {
  return EFFORT_LEVELS.indexOf(level);
}

type EffortAnswer = { readonly ok: true; readonly effort: EffortLevel; readonly moved: readonly string[] } | { readonly ok: false; readonly problem: string };

/**
 * The effort inside the band, then the level the model really runs at: a model that lacks a level runs at the
 * highest it has below it, which must not fall under the band's lowest.
 */
function clampEffort(band: Band, levels: readonly EffortLevel[] | undefined, model: string | undefined, wanted: EffortLevel | undefined, origin: LaunchOrigin): EffortAnswer {
  const { lowest, highest, usual } = band.effort;
  const range = `${lowest} to ${highest}`;
  let asked = wanted ?? usual;
  const moved: string[] = [];
  const side = sideOf(effortRank(asked) < effortRank(lowest), effortRank(asked) > effortRank(highest));
  if (side !== 'inside') {
    if (origin === 'explicit') {
      return { ok: false, problem: `effort ${asked} is outside the effort range ${range}` };
    }
    const to = side === 'below' ? lowest : highest;
    moved.push(`effort ${asked} moved to ${to}, inside ${range}`);
    asked = to;
  }
  if (levels === undefined) {
    return { ok: true, effort: asked, moved };
  }
  const runs = levels.filter((level) => effortRank(level) <= effortRank(asked)).at(-1);
  if (runs !== undefined && effortRank(runs) >= effortRank(lowest)) {
    if (runs !== asked) {
      moved.push(`${model ?? 'the model'} has no effort ${asked}, so it runs at ${runs}`);
    }
    return { ok: true, effort: runs, moved };
  }
  const higher = levels.find((level) => effortRank(level) > effortRank(asked) && effortRank(level) <= effortRank(highest));
  if (origin === 'automatic' && higher !== undefined) {
    const lacks = lowest === asked ? asked : `from ${lowest} to ${asked}`;
    moved.push(`${model ?? 'the model'} has no effort ${lacks}, so it runs at ${higher}`);
    return { ok: true, effort: higher, moved };
  }
  return { ok: false, problem: `${model ?? 'the model'} runs effort ${asked} at ${runs ?? 'no level it has'}, below the effort range ${range}` };
}

/** The levels the model has, lowest first, in teamrig's scale; undefined when the host cannot tell. */
function levelsOf(ladder: ModelLadder | undefined, model: string | undefined): readonly EffortLevel[] | undefined {
  const named = ladder === undefined || model === undefined ? undefined : ladder.effortsOf(model);
  return named === undefined ? undefined : EFFORT_LEVELS.filter((level) => named.includes(level));
}

/**
 * The model and effort a launch runs on inside the band. An ask inside is kept; a part left out takes the band's
 * usual (its pin first). Outside, an automatic launch moves to the nearest end (or to the usual when the model spans
 * past both) and an explicit one is refused, naming the band. A model of no family on the ladder is always refused.
 * With no ladder the model passes through and only the effort is bounded.
 */
export function clampLaunch(band: Band, ladder: ModelLadder | undefined, wanted: WantedLaunch, origin: LaunchOrigin): ClampAnswer {
  const model: ModelAnswer = ladder === undefined ? { ok: true, model: wanted.model } : clampModel(band, ladder, wanted.model, origin);
  if (!model.ok) {
    return model;
  }
  const effort = clampEffort(band, levelsOf(ladder, model.model), model.model, wanted.effort, origin);
  if (!effort.ok) {
    return effort;
  }
  return { ok: true, model: model.model, effort: effort.effort, moved: [...(model.moved === undefined ? [] : [model.moved]), ...effort.moved] };
}
