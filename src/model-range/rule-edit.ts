// One edit of a store's range rules (T391, slice P2b), for `teamrig policy set`: pure, so the preview and the write
// under the lock run the same edit, and both stores (the team config and the person's own file) share it.
import { isDeepStrictEqual } from 'node:util';
import type { EffortPart, ModelPart, PolicyRule, WorkKind } from '../config/types.ts';
import type { ModelLadder } from '../ports/host/models.ts';

/** The place a rule holds at in its store; a store keeps one rule a place. */
export interface RulePlace {
  readonly area?: string;
  readonly kind?: WorkKind;
}

/** The ends an edit sets; an end left out keeps what the place's rule holds. */
export interface RuleEnds {
  readonly model?: ModelPart;
  readonly effort?: EffortPart;
}

/** Sets the given ends at a place, or removes the place's whole rule. */
export type RuleEdit = { readonly kind: 'set'; readonly ends: RuleEnds } | { readonly kind: 'clear' };

/** The store's rules after an edit, and the place's rule on each side of it: none before a new one, none after a clear. */
export interface EditedRules {
  readonly rules: readonly PolicyRule[];
  readonly before?: PolicyRule;
  readonly after?: PolicyRule;
}

export type RuleEditAnswer = { readonly ok: true; readonly value: EditedRules } | { readonly ok: false; readonly problem: string };

/** The place in words: `every area and kind`, `area api`, `lookup work` or `area api, lookup work`. */
export function placeText(place: RulePlace): string {
  const parts = [...(place.area === undefined ? [] : [`area ${place.area}`]), ...(place.kind === undefined ? [] : [`${place.kind} work`])];
  return parts.length === 0 ? 'every area and kind' : parts.join(', ');
}

/** `model mid..large, usual large, pinned x`: one part's ends, or nothing for a part the rule leaves out. */
function partText(name: string, part: ModelPart | EffortPart | undefined): readonly string[] {
  if (part === undefined) return [];
  const range = part.lowest === undefined && part.highest === undefined ? [] : [`${part.lowest ?? ''}..${part.highest ?? ''}`];
  const pin = 'pin' in part && part.pin !== undefined ? [`pinned ${part.pin}`] : [];
  return [`${name} ${[...range, ...(part.usual === undefined ? [] : [`usual ${part.usual}`]), ...pin].join(', ')}`];
}

/** The ends a rule sets, in words: `model mid..large, usual large; effort ..high`. */
export function ruleText(rule: RuleEnds): string {
  return [...partText('model', rule.model), ...partText('effort', rule.effort)].join('; ');
}

/** The part with the given ends over the stored ones; undefined when neither side sets an end. */
function mergedPart<Part extends object>(stored: Part | undefined, given: Part | undefined): Part | undefined {
  if (given === undefined || Object.keys(given).length === 0) return stored;
  return stored === undefined ? given : { ...stored, ...given };
}

function mergedRule(place: RulePlace, stored: PolicyRule | undefined, ends: RuleEnds): PolicyRule {
  const model = mergedPart(stored?.model, ends.model);
  const effort = mergedPart(stored?.effort, ends.effort);
  return {
    ...(place.area === undefined ? {} : { area: place.area }),
    ...(place.kind === undefined ? {} : { kind: place.kind }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

/**
 * The store's rules with one place edited: its rule changes where it stands and a new one goes last, so an edit never
 * reorders the file. Refused when it would change nothing, so no write and no log line stands for a change not made.
 */
export function editRules(rules: readonly PolicyRule[], place: RulePlace, edit: RuleEdit): RuleEditAnswer {
  const before = rules.find((rule) => rule.area === place.area && rule.kind === place.kind);
  if (edit.kind === 'clear') {
    if (before === undefined) return { ok: false, problem: `no rule is stored for ${placeText(place)}, so there is none to clear` };
    return { ok: true, value: { rules: rules.filter((rule) => rule !== before), before } };
  }
  const after = mergedRule(place, before, edit.ends);
  if (after.model === undefined && after.effort === undefined) return { ok: false, problem: 'it sets no end: give it a model or effort end' };
  if (before === undefined) return { ok: true, value: { rules: [...rules, after], after } };
  if (isDeepStrictEqual(before, after)) return { ok: false, problem: `the rule for ${placeText(place)} holds these ends already` };
  return { ok: true, value: { rules: rules.map((rule) => (rule === before ? after : rule)), before, after } };
}

/**
 * Why the host's ladder refuses the given model ends, or undefined when it knows every one. Asked of the edit itself,
 * as the band's own check misses a misspelt name wherever a narrower rule hides it.
 */
export function endsProblem(ends: RuleEnds, ladder: ModelLadder): string | undefined {
  const names = ladder.families.map(({ name }) => name);
  const given = [
    ['lowest', ends.model?.lowest],
    ['usual', ends.model?.usual],
    ['highest', ends.model?.highest],
  ] as const;
  for (const [end, family] of given) {
    if (family !== undefined && !names.includes(family)) return `the ${end} model ${family} is no model family teamrig knows: ${names.join(', ')}`;
  }
  const pin = ends.model?.pin;
  return pin !== undefined && ladder.placeOf(pin) === undefined ? `the pinned model ${pin} is of no model family teamrig knows` : undefined;
}
