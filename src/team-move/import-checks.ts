import { join } from 'node:path';
import { OWNER_GATED_KEYS } from '../config/owner-gated.ts';
import { parseConfig } from '../config/parse.ts';
import { Roster } from '../config/roster.ts';
import type { AccountBudget, KitConfig, RuleConflict } from '../config/types.ts';
import { unknownConfigKeys } from '../config/unknown-keys.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import type { Task } from '../register/fold.ts';
import { shortSha256 } from '../register/hand-step.ts';
import { layoutPaths, MissingSegmentError, readWorkingSet, type LayoutFiles } from '../register/layout.ts';
import type { TaskElsewhere } from '../register/tree.ts';
import type { KeptRule, TeamRules } from '../rules/pack.ts';
import { planTeamDetach, type DetachingTeam, type DetachPlan, type DetachTree } from '../setup/team-detach.ts';
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAbovePath, bundleFilePath } from './bundle-format.ts';
import type { ImportPlan, ImportRefusal, PlannedTeam } from './import-plan.ts';
import { checkParentSupplies, type ParentSupply } from './parent-supply.ts';
import { leftAbouts, type LeftAbout } from './project-about.ts';

/**
 * The checks a team import runs on what its plan would write (T5476 design, section 2; T5950 slice I1): each team's
 * config read as this teamrig reads it, a key its schema does not describe refused, and the owner-gated keys it sets
 * listed first for the dry run; and each team the import makes a root team planned as `team detach` plans it
 * (T5469), from its register and the teams above it, bundled or left behind with their context in the bundle
 * (T5979). It reads only the plan's texts.
 */

/** The team config's file in a team's folder. */
const CONFIG_PATH = 'config.json';

/** The team's rules file and its register's events, in a team's folder (TeamPaths teamRules, events). */
const RULES_PATH = 'rules.md';
export const EVENTS_PATH = 'state/events.jsonl';

/** A team's imported config: what it parsed to, its JSON, and the owner-gated keys it sets, dotted. */
export interface ImportedConfig {
  readonly team: string;
  readonly config: KitConfig;
  readonly record: JsonRecord;
  /** The week keys of the team above it in the bundle, which its config was read over; undefined when none came. */
  readonly budgetAbove: AccountBudget | undefined;
  readonly gatedKeys: readonly string[];
}

/** What the bundle holds of a team above that stayed behind, as this teamrig reads it. */
type AboveContext = Pick<KitConfig, 'budget' | 'ruleConflicts'>;

export interface ImportChecks {
  readonly configs: readonly ImportedConfig[];
  /** The detach of each team the import makes a root team, which the import writes in place of its config. */
  readonly detaches: readonly DetachPlan[];
  /** The keys of the account's week each team hung under a new parent sets that the parent would supply, kept or dropped. */
  readonly supplies: readonly ParentSupply[];
  /** The project's `about` block of each team hung under a new parent, which its config here is written without. */
  readonly leftAbouts: readonly LeftAbout[];
  /** The audits, open owner cards and approvals the import leaves behind, by task. */
  readonly uncarried: readonly UncarriedMark[];
  readonly refusals: readonly ImportRefusal[];
}

/** An audit, open owner card, security verdict, owner decision or approval of a task that does not cross to this machine. */
export interface UncarriedMark {
  readonly team: string;
  readonly task: string;
  readonly kind: 'audit' | 'owner card' | 'security verdict' | 'owner decision' | 'leader decision' | 'approval';
  /** The audited file and its pin, the card's question, who gave the verdict, decision or approval and when. */
  readonly detail: string;
}

export interface ImportCheckInput {
  readonly plan: ImportPlan;
  /** The config schema of this teamrig, which every key of an imported config must be described in. */
  readonly schema: JsonRecord;
  /** The day of the import, YYYY-MM-DD on the team's clock, for the heading of the rules a detach copies. */
  readonly day: string;
  /** The week keys of each team already in this home that the import names as a parent; none when absent. */
  readonly budgetsHere?: ReadonlyMap<string, AccountBudget>;
  /** The owner's `--drop-keys`: each team's dotted key names to drop; none when absent. */
  readonly drops?: ReadonlyMap<string, readonly string[]>;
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
    if (file.text === undefined) {
      // binaryTextFilesOf refuses it, naming why.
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

/** Whether a config issue is about one of the two keys a context file holds. */
function isOfContext(path: string): boolean {
  return /^(budget|ruleConflicts)\b/.test(path);
}

/**
 * The context of each team above that stayed behind, by team, read by the config's own reader and refused as a config
 * is: no JSON object, a key the schema does not describe, a value this teamrig cannot read. It holds no sessions or
 * roles, so what the reader says of those is no fault of the file. A team whose context was left out has none.
 */
function aboveContextsOf(plan: ImportPlan, schema: JsonRecord, refuse: Refuse): Map<string, AboveContext> {
  const contexts = new Map<string, AboveContext>();
  for (const { name, context } of plan.above) {
    if (context === undefined) {
      continue;
    }
    const at = bundleAbovePath(name, ABOVE_CONTEXT);
    const record = parseObject(context);
    if (record === undefined) {
      refuse(at, 'is no JSON object');
      continue;
    }
    for (const key of unknownConfigKeys(schema, record)) {
      refuse(at, `sets ${key}, a key this teamrig's config schema does not describe`);
    }
    const parsed = parseConfig(record);
    for (const issue of [...parsed.issues, ...parsed.warnings].filter(({ path }) => isOfContext(path))) {
      refuse(at, `${issue.path}: ${issue.message}`);
    }
    contexts.set(name, parsed.config);
  }
  return contexts;
}

/**
 * One team's config read with the account's week keys of the team above it in the bundle, as it runs there; every issue,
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

/**
 * The configs of the plan's teams, each team above read first, so its week keys reach the teams under it; those of a
 * team that stayed behind come from its context.
 */
function checkConfigs(input: ImportCheckInput, contexts: ReadonlyMap<string, AboveContext>, refuse: Refuse): ImportedConfig[] {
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
    const left = team.bundleParent === undefined ? undefined : contexts.get(team.bundleParent);
    const budgetAbove = parent === undefined ? left?.budget : visit(parent, depth + 1)?.config.budget;
    const config = checkConfig(team, record, budgetAbove, input.schema, refuse);
    const imported: ImportedConfig = { team: team.name, config, record, budgetAbove, gatedKeys: gatedKeysOf(record) };
    checked.set(team.name, imported);
    return imported;
  };
  return input.plan.teams.flatMap((team) => {
    const imported = visit(team, 0);
    return imported === undefined ? [] : [imported];
  });
}

/** A team's register files, read from the plan at their paths in the team's folder. */
function planFilesOf(plan: ImportPlan, team: string): LayoutFiles {
  return {
    read: (path) => Promise.resolve(plan.files.find((file) => file.team === team && file.path === path)?.text),
  };
}

/** Each checked team's working set, by team; a team whose register names a segment the bundle lacks is refused. */
async function tasksOf(plan: ImportPlan, configs: readonly ImportedConfig[], refuse: Refuse): Promise<Map<string, ReadonlyMap<string, Task>>> {
  const tasks = new Map<string, ReadonlyMap<string, Task>>();
  for (const { team } of configs) {
    try {
      tasks.set(team, (await readWorkingSet(planFilesOf(plan, team), layoutPaths(EVENTS_PATH))).state.tasks);
    } catch (error) {
      if (!(error instanceof MissingSegmentError)) {
        throw error;
      }
      refuse(bundleFilePath(team, error.path), 'is missing: the register names it, so its tasks cannot be read');
    }
  }
  return tasks;
}

/**
 * The names of the teams above `team` in the bundle's tree, root first: imported ones and ones that stayed behind, in
 * any order, as a team can stay behind between two that move. The chain ends at a team the bundle holds nothing of.
 */
function ancestorsOf(team: PlannedTeam, plan: ImportPlan): string[] {
  const parents = new Map([
    ...plan.above.map(({ name, parent }) => [name, parent] as const),
    ...plan.teams.map(({ name, bundleParent }) => [name, bundleParent] as const),
  ]);
  const above: string[] = [];
  let at = team.bundleParent;
  while (at !== undefined && parents.has(at) && !above.includes(at)) {
    above.unshift(at);
    at = parents.get(at);
  }
  return above;
}

/**
 * The rules.md of each team above, root first: an imported team's at the path the import writes it to, one of a team
 * that stayed behind at its place in the bundle.
 */
function rulesAboveOf(above: readonly string[], plan: ImportPlan): TeamRules[] {
  return above.flatMap((ancestor): TeamRules[] => {
    const file = plan.files.find((planned) => planned.team === ancestor && planned.path === RULES_PATH);
    if (file?.text !== undefined) {
      return [{ ancestor, path: file.target, text: file.text }];
    }
    const left = plan.above.find(({ name }) => name === ancestor)?.rules;
    return left === undefined ? [] : [{ ancestor, path: bundleAbovePath(ancestor, ABOVE_RULES), text: left }];
  });
}

/** The kept rules of each team above, tagged with the team that kept it. */
function keptAboveOf(above: readonly string[], keptOf: (team: string) => readonly RuleConflict[]): KeptRule[] {
  return above.flatMap((ancestor) => keptOf(ancestor).map((rule): KeptRule => ({ ...rule, team: ancestor })));
}

/** Every other checked team's tasks, by id, with the team that holds each. */
function elsewhereOf(team: string, tasks: ReadonlyMap<string, ReadonlyMap<string, Task>>): Map<string, TaskElsewhere> {
  const elsewhere = new Map<string, TaskElsewhere>();
  for (const [holder, held] of tasks) {
    if (holder === team) {
      continue;
    }
    for (const task of held.values()) {
      elsewhere.set(task.id, { team: holder, task });
    }
  }
  return elsewhere;
}

/**
 * The detach of each team the import makes a root team (its parent stays behind, `--layout`), planned as `team
 * detach` plans it from the teams above it, bundled or left behind: its roles moved to its lead, the rules above it
 * appended.
 */
function checkDetaches(
  input: ImportCheckInput,
  configs: readonly ImportedConfig[],
  contexts: ReadonlyMap<string, AboveContext>,
  tasks: ReadonlyMap<string, ReadonlyMap<string, Task>>,
  refuse: Refuse,
): DetachPlan[] {
  const { plan } = input;
  const byTeam = new Map(configs.map((config) => [config.team, config]));
  const keptOf = (team: string): readonly RuleConflict[] => (byTeam.get(team)?.config ?? contexts.get(team))?.ruleConflicts ?? [];
  const madeRoot = plan.teams.filter((team) => team.madeRoot && byTeam.has(team.name));
  return madeRoot.flatMap((team): DetachPlan[] => {
    const imported = byTeam.get(team.name);
    const own = tasks.get(team.name);
    if (imported === undefined || own === undefined) {
      return [];
    }
    const above = ancestorsOf(team, plan);
    const detaching: DetachingTeam = {
      team: team.name,
      config: imported.config,
      record: imported.record,
      paths: { home: team.folder, state: join(team.folder, 'state') },
      roster: new Roster(imported.config, team.name),
    };
    const tree: DetachTree = {
      rulesAbove: rulesAboveOf(above, plan),
      keptAbove: keptAboveOf(above, keptOf),
      tasks: own,
      elsewhere: elsewhereOf(team.name, tasks),
      highest: plan.highestId,
    };
    const detach = planTeamDetach(detaching, tree, { roles: {}, day: input.day });
    if (!detach.ok) {
      refuse(`team ${team.name}`, detach.problem);
      return [];
    }
    return [detach.value];
  });
}

/** The files teamrig reads as text that the bundle carries as bytes: their config, rules and events cannot be read. */
function binaryTextFilesOf(plan: ImportPlan, refuse: Refuse): void {
  const read = new Set([CONFIG_PATH, RULES_PATH, EVENTS_PATH]);
  for (const file of plan.files) {
    if (file.text === undefined && read.has(file.path)) {
      refuse(bundleFilePath(file.team, file.path), 'is no text, but teamrig reads it as text');
    }
  }
}

/** The checks of an import plan: every refusal at once, so a dry run lists all that stops the import. */
export async function checkImport(input: ImportCheckInput): Promise<ImportChecks> {
  const refusals: ImportRefusal[] = [];
  const refuse: Refuse = (subject, reason) => {
    refusals.push({ subject, reason });
  };
  binaryTextFilesOf(input.plan, refuse);
  const contexts = aboveContextsOf(input.plan, input.schema, refuse);
  const configs = checkConfigs(input, contexts, refuse);
  const tasks = await tasksOf(input.plan, configs, refuse);
  const detaches = checkDetaches(input, configs, contexts, tasks, refuse);
  const records = new Map(configs.map((config) => [config.team, config.record]));
  const supplies = checkParentSupplies(
    {
      plan: input.plan,
      records,
      detaches,
      budgetsBefore: new Map(configs.map((config) => [config.team, config.budgetAbove])),
      budgetsHere: input.budgetsHere ?? new Map(),
      drops: input.drops ?? new Map(),
    },
    refuse,
  );
  return { configs, detaches, supplies, leftAbouts: leftAbouts(input.plan, records), uncarried: uncarriedOf(tasks), refusals };
}

/**
 * What of each task stays behind (design section 2): an audit pins a hand step file's bytes, which the token
 * rewrite changes, so the step is audited again here; an open owner card, a security verdict, an owner decision and an
 * approval not yet used were given on the old machine. The import writes none of them, and its dry run lists each.
 * A verdict and a decision are listed with no card too: a status change drops the card but keeps the verdict, and a
 * card set again with the same text would pass the security gate on the old reviewer's read (T6023 C4).
 */
function uncarriedOf(tasks: ReadonlyMap<string, ReadonlyMap<string, Task>>): UncarriedMark[] {
  return [...tasks].flatMap(([team, held]) =>
    [...held.values()].flatMap((task): UncarriedMark[] => [
      ...task.audits.map((audit): UncarriedMark => ({ team, task: task.id, kind: 'audit', detail: `${audit.path} at ${shortSha256(audit.sha256)}` })),
      ...(task.card === null ? [] : [{ team, task: task.id, kind: 'owner card' as const, detail: task.card.question }]),
      ...(task.securityVerdict === null
        ? []
        : [{ team, task: task.id, kind: 'security verdict' as const, detail: `by ${task.securityVerdict.by} at ${task.securityVerdict.at}` }]),
      ...(task.decided === null
        ? []
        : [
            {
              team,
              task: task.id,
              kind: task.decided.of === undefined ? ('owner decision' as const) : ('leader decision' as const),
              detail: `${task.decided.of === undefined ? '' : `${task.decided.of}'s, `}recorded by ${task.decided.by} at ${task.decided.at}`,
            },
          ]),
      ...(task.answer === null ? [] : [{ team, task: task.id, kind: 'approval' as const, detail: `${task.answer.verdict} by ${task.answer.by} at ${task.answer.at}` }]),
    ]),
  );
}
