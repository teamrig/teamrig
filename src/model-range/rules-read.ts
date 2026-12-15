// The model and effort range rules (T391, slice P2a) live in two stores: the user's own policy file, holding rules for
// every team of that person, and the team config's `policy` block, holding the project's and its areas' rules. Both
// are read here, by one parser, so a rule means the same in either; the stores differ only in that a team rule may
// name an area.
import type { JsonRecord } from '../core/guards.ts';
import type { Check, ConfigReader } from '../config/reader.ts';
import { EFFORT_LEVELS, isEffortLevel, type EffortLevel } from '../config/types.ts';
import { WORK_KINDS, type EffortPart, type ModelPart, type WorkKind } from './band.ts';

/** One stored rule; its scope comes from the store and from `area`, which only a team rule may set. */
export interface PolicyRule {
  /** The session id of the area it holds for; absent, the whole project (or, in the user file, every project). */
  readonly area?: string;
  /** The kind of work it holds for; absent, every kind. */
  readonly kind?: WorkKind;
  readonly model?: ModelPart;
  readonly effort?: EffortPart;
}

/** Past this many rules a store is refused: a range is a handful of rules, so more is a mistake, not a need. */
export const MAX_POLICY_RULES = 100;

const RULE_KEYS = ['kind', 'model', 'effort'] as const;
const MODEL_KEYS = ['lowest', 'usual', 'highest', 'pin'] as const;
const EFFORT_KEYS = ['lowest', 'usual', 'highest'] as const;

export function isWorkKind(value: unknown): value is WorkKind {
  return WORK_KINDS.some((kind) => kind === value);
}

function oneOf(names: readonly string[]): (value: string) => string | undefined {
  return (value) => (names.includes(value) ? undefined : `expected one of ${names.join(', ')}`);
}

/** Refuses any key outside `known`: a misspelt end would otherwise leave that end unbounded without a word. */
function onlyKeys(read: ConfigReader, raw: JsonRecord, path: string, known: readonly string[]): void {
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) {
      read.report(`${path}.${key}`, `is no key here; it holds only ${known.join(', ')}`);
    }
  }
}

function readModel(read: ConfigReader, rule: JsonRecord, path: string): ModelPart | undefined {
  const raw = read.section(rule, 'model', path);
  const modelPath = `${path}.model`;
  onlyKeys(read, raw, modelPath, MODEL_KEYS);
  // A model end is a family name and the pin a model id: both are checked against the host's ladder where the band is
  // resolved, since the config is shared by every AI CLI and only the host knows its models.
  const lowest = read.optionalString(raw, 'lowest', modelPath);
  const usual = read.optionalString(raw, 'usual', modelPath);
  const highest = read.optionalString(raw, 'highest', modelPath);
  const pin = read.optionalString(raw, 'pin', modelPath);
  const part: ModelPart = {
    ...(lowest === undefined ? {} : { lowest }),
    ...(usual === undefined ? {} : { usual }),
    ...(highest === undefined ? {} : { highest }),
    ...(pin === undefined ? {} : { pin }),
  };
  return Object.keys(part).length === 0 ? undefined : part;
}

function effortEnd(read: ConfigReader, raw: JsonRecord, key: string, path: string): EffortLevel | undefined {
  const value = read.optionalString(raw, key, path, oneOf(EFFORT_LEVELS));
  return isEffortLevel(value) ? value : undefined;
}

function readEffort(read: ConfigReader, rule: JsonRecord, path: string): EffortPart | undefined {
  const raw = read.section(rule, 'effort', path);
  const effortPath = `${path}.effort`;
  onlyKeys(read, raw, effortPath, EFFORT_KEYS);
  const lowest = effortEnd(read, raw, 'lowest', effortPath);
  const usual = effortEnd(read, raw, 'usual', effortPath);
  const highest = effortEnd(read, raw, 'highest', effortPath);
  const part: EffortPart = {
    ...(lowest === undefined ? {} : { lowest }),
    ...(usual === undefined ? {} : { usual }),
    ...(highest === undefined ? {} : { highest }),
  };
  return Object.keys(part).length === 0 ? undefined : part;
}

/** Whether a store's rules may name an area, and the check each named area must pass (a team's: one of its sessions). */
export type AreaRule = { readonly allowed: false } | { readonly allowed: true; readonly check: Check<string> };

function readRule(read: ConfigReader, value: unknown, path: string, areas: AreaRule): PolicyRule | undefined {
  const raw = read.objectItem(value, path);
  if (raw === undefined) {
    return undefined;
  }
  onlyKeys(read, raw, path, areas.allowed ? ['area', ...RULE_KEYS] : RULE_KEYS);
  const area = areas.allowed ? read.optionalString(raw, 'area', path, areas.check) : undefined;
  if (areas.allowed && raw['area'] !== undefined && area === undefined) {
    // A refused area must not leave the rule holding for the whole project.
    return undefined;
  }
  const kindValue = read.optionalString(raw, 'kind', path, oneOf(WORK_KINDS));
  const kind = isWorkKind(kindValue) ? kindValue : undefined;
  const model = readModel(read, raw, path);
  const effort = readEffort(read, raw, path);
  if (model === undefined && effort === undefined) {
    read.report(path, 'sets no end: give it a model or effort end');
    return undefined;
  }
  return {
    ...(area === undefined ? {} : { area }),
    ...(kind === undefined ? {} : { kind }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

function placeKey(rule: PolicyRule): string {
  return `${rule.area ?? ''}\u0000${rule.kind ?? ''}`;
}

/**
 * The `rules` list under `parent`. `areas` says whether a rule may name an area (a team store) or not (the user store).
 * Two rules for one place are refused: which of them holds would hang on their order in the file.
 */
export function readPolicyRules(read: ConfigReader, parent: JsonRecord, path: string, areas: AreaRule): readonly PolicyRule[] {
  const rules = read.list(parent, 'rules', path, [], (value, itemPath) => readRule(read, value, itemPath, areas), MAX_POLICY_RULES);
  const seen = new Set<string>();
  const kept: PolicyRule[] = [];
  const rulesPath = path === '' ? 'rules' : `${path}.rules`;
  for (const rule of rules) {
    const key = placeKey(rule);
    if (seen.has(key)) {
      const where = [rule.area === undefined ? undefined : `area ${rule.area}`, rule.kind === undefined ? undefined : `${rule.kind} work`].filter((part) => part !== undefined);
      read.report(rulesPath, `holds two rules for ${where.length === 0 ? 'every area and kind' : where.join(', ')}; merge them into one`);
      continue;
    }
    seen.add(key);
    kept.push(rule);
  }
  return kept;
}
