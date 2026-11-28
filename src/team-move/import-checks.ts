import { OWNER_GATED_KEYS } from '../config/owner-gated.ts';
import { parseConfig } from '../config/parse.ts';
import type { AccountBudget, KitConfig } from '../config/types.ts';
import { unknownConfigKeys } from '../config/unknown-keys.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { bundleFilePath } from './bundle-format.ts';
import type { ImportPlan, ImportRefusal, PlannedTeam } from './import-plan.ts';

/**
 * The checks a team import runs on what its plan would write (T5476 design, section 2; T5950 slice I1): each team's
 * config read as this teamrig reads it, a key its schema does not describe refused, and the owner-gated keys it sets
 * listed first for the dry run. Pure: it reads only the plan's texts.
 */

/** The team config's file in a team's folder. */
const CONFIG_PATH = 'config.json';

/** A team's imported config: what it parsed to, its JSON, and the owner-gated keys it sets, dotted. */
export interface ImportedConfig {
  readonly team: string;
  readonly config: KitConfig;
  readonly record: JsonRecord;
  readonly gatedKeys: readonly string[];
}

export interface ImportChecks {
  readonly configs: readonly ImportedConfig[];
  readonly refusals: readonly ImportRefusal[];
}

export interface ImportCheckInput {
  readonly plan: ImportPlan;
  /** The config schema of this teamrig, which every key of an imported config must be described in. */
  readonly schema: JsonRecord;
}

type Refuse = (subject: string, reason: string) => void;

/** Whether `record` holds a value at `keyPath`. */
function holds(record: JsonRecord, keyPath: readonly string[]): boolean {
  let at: unknown = record;
  for (const step of keyPath) {
    at = isRecord(at) ? at[step] : undefined;
  }
  return at !== undefined;
}

/** The owner-gated keys `record` sets, dotted, in the gate list's order. */
function gatedKeysOf(record: JsonRecord): string[] {
  return OWNER_GATED_KEYS.filter((keyPath) => holds(record, keyPath)).map((keyPath) => keyPath.join('.'));
}

/** Each team's config JSON from the plan, the team refused when it has none or it is no JSON object. */
function recordsOf(plan: ImportPlan, refuse: Refuse): Map<string, JsonRecord> {
  const records = new Map<string, JsonRecord>();
  for (const team of plan.teams) {
    const file = plan.files.find((planned) => planned.team === team.name && planned.path === CONFIG_PATH);
    if (file === undefined) {
      refuse(`team ${team.name}`, `carries no ${CONFIG_PATH}`);
      continue;
    }
    const record = parseObject(file.text);
    if (record === undefined) {
      refuse(bundleFilePath(team.name, CONFIG_PATH), 'is no JSON object');
      continue;
    }
    records.set(team.name, record);
  }
  return records;
}

/**
 * One team's config read with the account's week keys of the bundled team above it, as it runs there; every issue,
 * every warning (a value this teamrig cannot read) and every unknown key refused, and its tree link held to the
 * manifest's.
 */
function checkConfig(team: PlannedTeam, record: JsonRecord, above: AccountBudget | undefined, schema: JsonRecord, refuse: Refuse): KitConfig {
  const at = bundleFilePath(team.name, CONFIG_PATH);
  for (const key of unknownConfigKeys(schema, record)) {
    refuse(at, `sets ${key}, a key this teamrig's config schema does not describe`);
  }
  const parsed = parseConfig(record, above);
  for (const issue of [...parsed.issues, ...parsed.warnings]) {
    refuse(at, `${issue.path}: ${issue.message}`);
  }
  const link = parsed.config.team;
  if (link !== undefined && link.id !== team.name) {
    refuse(at, `names its team ${link.id}, but the manifest holds it as ${team.name}`);
  }
  if (link?.parent !== team.bundleParent) {
    refuse(at, `names its parent ${link?.parent ?? 'none'}, but the manifest's tree has ${team.bundleParent ?? 'none'}`);
  }
  return parsed.config;
}

/** The configs of the plan's teams, each team above read first, so its week keys reach the teams under it. */
function checkConfigs(input: ImportCheckInput, refuse: Refuse): ImportedConfig[] {
  const records = recordsOf(input.plan, refuse);
  const byName = new Map(input.plan.teams.map((team) => [team.name, team]));
  const checked = new Map<string, ImportedConfig>();
  const visit = (team: PlannedTeam, depth: number): ImportedConfig | undefined => {
    const done = checked.get(team.name);
    const record = records.get(team.name);
    if (done !== undefined || record === undefined || depth > byName.size) {
      return done;
    }
    const parent = team.bundleParent === undefined ? undefined : byName.get(team.bundleParent);
    const above = parent === undefined ? undefined : visit(parent, depth + 1)?.config.budget;
    const config = checkConfig(team, record, above, input.schema, refuse);
    const imported: ImportedConfig = { team: team.name, config, record, gatedKeys: gatedKeysOf(record) };
    checked.set(team.name, imported);
    return imported;
  };
  return input.plan.teams.flatMap((team) => {
    const imported = visit(team, 0);
    return imported === undefined ? [] : [imported];
  });
}

/** The checks of an import plan: every refusal at once, so a dry run lists all that stops the import. */
export function checkImport(input: ImportCheckInput): ImportChecks {
  const refusals: ImportRefusal[] = [];
  const refuse: Refuse = (subject, reason) => {
    refusals.push({ subject, reason });
  };
  const configs = checkConfigs(input, refuse);
  return { configs, refusals };
}
