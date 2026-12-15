import { EFFORT_LEVELS, type EffortLevel } from '../config/types.ts';
import type { ModelLadder } from '../ports/host/models.ts';

/** The kinds of work a range may set apart; a session's own turns are always `work`. */
export const WORK_KINDS = ['work', 'research', 'checklist', 'lookup'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** A rule's model part: family names on the host's ladder, and a model the launch passes instead of the usual one. */
export interface ModelPart {
  readonly lowest?: string;
  readonly highest?: string;
  readonly usual?: string;
  readonly pin?: string;
}

/** A rule's effort part, on teamrig's scale. */
export interface EffortPart {
  readonly lowest?: EffortLevel;
  readonly highest?: EffortLevel;
  readonly usual?: EffortLevel;
}

/** Where a rule holds: for every team and project of the user, or for one project or one area of it. */
export type RangeScope = { readonly scope: 'user' } | { readonly scope: 'project' | 'area'; readonly target: string };

/** One rule of a user's range; any part left out comes from the next broader rule. */
export type RangeRule = RangeScope & {
  /** The kind of work it holds for; absent, every kind. */
  readonly kind?: WorkKind;
  readonly model?: ModelPart;
  readonly effort?: EffortPart;
};

/** A whole band: every end set. */
export interface Band {
  readonly model: Required<Omit<ModelPart, 'pin'>> & Pick<ModelPart, 'pin'>;
  readonly effort: Required<EffortPart>;
}

/** Where a launch runs: the project, the area (a session id or group name) and the kind of work. */
export interface BandPlace {
  readonly project: string;
  readonly area: string;
  readonly kind: WorkKind;
}

/** Where each end of a band came from: the label of the rule that set it, or teamrig's default. */
export interface BandSources {
  readonly model: { readonly lowest: string; readonly usual: string; readonly highest: string; readonly pin?: string };
  readonly effort: { readonly lowest: string; readonly usual: string; readonly highest: string };
}

export type BandAnswer = { readonly ok: true; readonly band: Band; readonly from: BandSources } | { readonly ok: false; readonly problem: string };

interface Source {
  readonly rule: RangeRule;
  readonly label: string;
}

function labelOf(rule: RangeRule): string {
  const where = rule.scope === 'user' ? 'your general rule' : `${rule.scope} ${rule.target}`;
  return rule.kind === undefined ? where : `${where}, ${rule.kind} work`;
}

/** The rules that hold at the place, narrowest first: area and kind, area, project and kind, project, user and kind, user. */
function sourcesAt(rules: readonly RangeRule[], place: BandPlace): readonly Source[] {
  const scopes = [
    (rule: RangeRule) => rule.scope === 'area' && rule.target === place.area,
    (rule: RangeRule) => rule.scope === 'project' && rule.target === place.project,
    (rule: RangeRule) => rule.scope === 'user',
  ];
  return scopes.flatMap((inScope) =>
    [place.kind, undefined].flatMap((kind) => rules.filter((rule) => inScope(rule) && rule.kind === kind).map((rule) => ({ rule, label: labelOf(rule) }))),
  );
}

interface Picked<T> {
  readonly value: T;
  readonly from: string;
}

const FALLBACK_LABEL = "teamrig's default";

function pick<T>(sources: readonly Source[], read: (rule: RangeRule) => T | undefined, fallback: T): Picked<T> {
  for (const { rule, label } of sources) {
    const value = read(rule);
    if (value !== undefined) {
      return { value, from: label };
    }
  }
  return { value: fallback, from: FALLBACK_LABEL };
}

function effortRank(level: EffortLevel): number {
  return EFFORT_LEVELS.indexOf(level);
}

function rankIn(ladder: ModelLadder, family: string): number | undefined {
  return ladder.families.find(({ name }) => name === family)?.rank;
}

function orderProblem(what: string, ends: readonly (Picked<string> & { readonly rank: number; readonly end: string })[]): string | undefined {
  for (let index = 1; index < ends.length; index += 1) {
    const lower = ends[index - 1];
    const upper = ends[index];
    if (lower !== undefined && upper !== undefined && lower.rank > upper.rank) {
      return `the ${what} range is empty: its ${lower.end} ${lower.value} (from ${lower.from}) is above its ${upper.end} ${upper.value} (from ${upper.from})`;
    }
  }
  return undefined;
}

function modelProblem(ladder: ModelLadder, ends: readonly (Picked<string> & { readonly end: string })[], pin: Picked<string> | undefined): string | undefined {
  const ranked = [];
  for (const end of ends) {
    const rank = rankIn(ladder, end.value);
    if (rank === undefined) {
      return `the model range's ${end.end} ${end.value} (from ${end.from}) is no model family teamrig knows: ${ladder.families.map(({ name }) => name).join(', ')}`;
    }
    ranked.push({ ...end, rank });
  }
  const order = orderProblem('model', ranked);
  if (order !== undefined || pin === undefined) {
    return order;
  }
  const place = ladder.placeOf(pin.value);
  const lowest = ranked[0];
  const highest = ranked[2];
  const floor = place === undefined ? undefined : rankIn(ladder, place.floor);
  const ceiling = place === undefined ? undefined : rankIn(ladder, place.ceiling);
  if (floor === undefined || ceiling === undefined) {
    return `the pinned model ${pin.value} (from ${pin.from}) is of no model family teamrig knows`;
  }
  if (lowest !== undefined && highest !== undefined && (floor < lowest.rank || ceiling > highest.rank)) {
    return `the pinned model ${pin.value} (from ${pin.from}) is outside the model range ${lowest.value} to ${highest.value}`;
  }
  return undefined;
}

/**
 * The band at a place: each end of the model and effort ranges from the narrowest rule that sets it, else from the
 * fallback. Refused, naming the clash, when a model end is no family on the ladder, an end order breaks (lowest ≤
 * usual ≤ highest) or the pin sits outside the band. With no ladder, the model ends are not checked: there the
 * range bounds the effort only.
 */
export function resolveBand(rules: readonly RangeRule[], place: BandPlace, fallback: Band, ladder?: ModelLadder): BandAnswer {
  const sources = sourcesAt(rules, place);
  const model = {
    lowest: pick(sources, (rule) => rule.model?.lowest, fallback.model.lowest),
    usual: pick(sources, (rule) => rule.model?.usual, fallback.model.usual),
    highest: pick(sources, (rule) => rule.model?.highest, fallback.model.highest),
  };
  const pin = pickPin(sources) ?? (fallback.model.pin === undefined ? undefined : { value: fallback.model.pin, from: FALLBACK_LABEL });
  const effort = {
    lowest: pick(sources, (rule) => rule.effort?.lowest, fallback.effort.lowest),
    usual: pick(sources, (rule) => rule.effort?.usual, fallback.effort.usual),
    highest: pick(sources, (rule) => rule.effort?.highest, fallback.effort.highest),
  };
  const modelEnds = [
    { ...model.lowest, end: 'lowest' },
    { ...model.usual, end: 'usual' },
    { ...model.highest, end: 'highest' },
  ];
  const problem =
    (ladder === undefined ? undefined : modelProblem(ladder, modelEnds, pin)) ??
    orderProblem('effort', [
      { ...effort.lowest, rank: effortRank(effort.lowest.value), end: 'lowest' },
      { ...effort.usual, rank: effortRank(effort.usual.value), end: 'usual' },
      { ...effort.highest, rank: effortRank(effort.highest.value), end: 'highest' },
    ]);
  if (problem !== undefined) {
    return { ok: false, problem };
  }
  return {
    ok: true,
    band: {
      model: { lowest: model.lowest.value, usual: model.usual.value, highest: model.highest.value, ...(pin === undefined ? {} : { pin: pin.value }) },
      effort: { lowest: effort.lowest.value, usual: effort.usual.value, highest: effort.highest.value },
    },
    from: {
      model: { lowest: model.lowest.from, usual: model.usual.from, highest: model.highest.from, ...(pin === undefined ? {} : { pin: pin.from }) },
      effort: { lowest: effort.lowest.from, usual: effort.usual.from, highest: effort.highest.from },
    },
  };
}

function pickPin(sources: readonly Source[]): Picked<string> | undefined {
  for (const { rule, label } of sources) {
    if (rule.model?.pin !== undefined) {
      return { value: rule.model.pin, from: label };
    }
  }
  return undefined;
}
