// What `teamrig policy` prints (T391, slice P2a): each session's band, and where each of its ends comes from, so a
// person sees what their own rules and the project's leave each area before anything enforces them.
import { EFFORT_LEVELS, isEffortLevel, WORK_KINDS, type EffortLevel, type PolicyRule, type WorkKind } from '../config/types.ts';
import type { HostModels } from '../ports/host/index.ts';
import { resolveBand, type Band, type BandAnswer, type RangeRule } from './band.ts';

/** The model ends a band shows on an AI CLI teamrig knows no models of: the range there bounds the effort only. */
export const UNKNOWN_MODEL = 'default';

/** Where no rule sets an effort end: no lower than medium, as low effort is a choice a rule makes, up to max. */
const FALLBACK_EFFORT = { lowest: 'medium', highest: 'max' } as const satisfies Partial<Record<string, EffortLevel>>;

export interface PolicyShowInput {
  readonly team: string;
  readonly sessions: readonly string[];
  readonly teamRules: readonly PolicyRule[];
  readonly userRules: readonly PolicyRule[];
  /** The AI CLI's models; undefined where teamrig knows none. */
  readonly models: HostModels | undefined;
}

/** The stored rules as the band reads them: the user's for every project, the team's for its project or one area. */
export function rangeRulesOf(team: string, teamRules: readonly PolicyRule[], userRules: readonly PolicyRule[]): readonly RangeRule[] {
  const parts = (rule: PolicyRule) => ({
    ...(rule.kind === undefined ? {} : { kind: rule.kind }),
    ...(rule.model === undefined ? {} : { model: rule.model }),
    ...(rule.effort === undefined ? {} : { effort: rule.effort }),
  });
  return [
    ...teamRules.map((rule): RangeRule => (rule.area === undefined ? { scope: 'project', target: team, ...parts(rule) } : { scope: 'area', target: rule.area, ...parts(rule) })),
    ...userRules.map((rule): RangeRule => ({ scope: 'user', ...parts(rule) })),
  ];
}

function rankOf(level: EffortLevel): number {
  return EFFORT_LEVELS.indexOf(level);
}

/**
 * The band where no rule sets an end: the model family the AI CLI starts its lead on, at every model end, so no rule
 * means no change of model; effort from medium to max, usually the lead's.
 */
export function fallbackBandOf(models: HostModels | undefined): { readonly band: Band; readonly checked: boolean } {
  const leadEffort = models?.leadDefault.effort;
  const usual = isEffortLevel(leadEffort) && rankOf(leadEffort) >= rankOf(FALLBACK_EFFORT.lowest) ? leadEffort : FALLBACK_EFFORT.lowest;
  const effort = { ...FALLBACK_EFFORT, usual };
  const place = models === undefined ? undefined : models.ladder?.placeOf(models.leadDefault.model);
  if (place === undefined) {
    const model = models?.leadDefault.model ?? UNKNOWN_MODEL;
    return { band: { model: { lowest: model, usual: model, highest: model }, effort }, checked: false };
  }
  return { band: { model: { lowest: place.floor, usual: place.floor, highest: place.ceiling }, effort }, checked: true };
}

const END_NAMES = ['lowest', 'usual', 'highest'] as const;

/** `from <label> (<ends>); ...`, the label setting most ends last as "the rest", so the usual line stays short; one label for every end reads `every end from <label>`. */
function fromText(answer: Extract<BandAnswer, { ok: true }>): string {
  const ends: (readonly [string, string])[] = [
    ...END_NAMES.map((end) => [`model ${end}`, answer.from.model[end]] as const),
    ...(answer.from.model.pin === undefined ? [] : [['model pin', answer.from.model.pin] as const]),
    ...END_NAMES.map((end) => [`effort ${end}`, answer.from.effort[end]] as const),
  ];
  const groups = new Map<string, string[]>();
  for (const [end, label] of ends) {
    groups.set(label, [...(groups.get(label) ?? []), end]);
  }
  const sorted = [...groups.entries()].sort((a, b) => a[1].length - b[1].length);
  const [only] = sorted;
  if (sorted.length === 1 && only !== undefined) {
    return `every end from ${only[0]}`;
  }
  return `from ${sorted.map(([label, named], index) => (index === sorted.length - 1 ? `${label} (the rest)` : `${label} (${named.join(', ')})`)).join('; ')}`;
}

function bandText(answer: BandAnswer, showModel: boolean): string {
  if (!answer.ok) {
    return `REFUSED ${answer.problem}`;
  }
  const { model, effort } = answer.band;
  const modelText = showModel ? `model ${model.lowest}..${model.highest} (usual ${model.usual}${model.pin === undefined ? '' : `, pinned ${model.pin}`}), ` : '';
  return `${modelText}effort ${effort.lowest}..${effort.highest} (usual ${effort.usual}); ${fromText(answer)}`;
}

/** Reads the band at each area and kind under the stored rules; the model ends are checked only where the AI CLI's ladder places its lead. */
function bandReaderOf(input: PolicyShowInput): (area: string, kind: WorkKind) => BandAnswer {
  const rules = rangeRulesOf(input.team, input.teamRules, input.userRules);
  const { band, checked } = fallbackBandOf(input.models);
  const ladder = checked ? input.models?.ladder : undefined;
  return (area, kind) => resolveBand(rules, { project: input.team, area, kind }, band, ladder);
}

/**
 * The first session and kind of work whose band `after` refuses and `before` did not, with why; undefined when a change
 * of the rules breaks no band. A band refused already is left out, so a clash elsewhere never blocks the edit mending it.
 */
export function newlyRefusedBand(before: PolicyShowInput, after: PolicyShowInput): string | undefined {
  const was = bandReaderOf(before);
  const is = bandReaderOf(after);
  for (const area of after.sessions) {
    for (const kind of WORK_KINDS) {
      const answer = is(area, kind);
      if (!answer.ok && was(area, kind).ok) return `${area}, ${kind} work: ${answer.problem}`;
    }
  }
  return undefined;
}

/** Each session's work band, then each other kind of work whose band differs from it. */
export function policyLines(input: PolicyShowInput): readonly string[] {
  const bandAt = bandReaderOf(input);
  const showModel = input.models !== undefined;
  const textAt = (area: string, kind: WorkKind): string => bandText(bandAt(area, kind), showModel);
  const head = `POLICY team ${input.team}: ${input.teamRules.length} team rule(s), ${input.userRules.length} of your own${showModel ? '' : '; this AI CLI has no models teamrig knows, so only effort is bounded'}`;
  return [
    head,
    ...input.sessions.flatMap((area) => {
      const work = textAt(area, 'work');
      const others = WORK_KINDS.filter((kind) => kind !== 'work').flatMap((kind) => {
        const text = textAt(area, kind);
        return text === work ? [] : [`  ${kind} work: ${text}`];
      });
      return [`${area}: ${work}`, ...others];
    }),
  ];
}
