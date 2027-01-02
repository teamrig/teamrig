import { isAbsolute, relative } from 'node:path';
import { parseConfig } from '../config/parse.ts';
import { ANCESTOR_ROLES, type AncestorRole, type Roster } from '../config/roster.ts';
import { ACCOUNT_BUDGET_KEYS, type KitConfig, type TeamDetached } from '../config/types.ts';
import { splitAddress } from '../core/address.ts';
import { isRecord, recordField, type JsonRecord } from '../core/guards.ts';
import type { TeamPaths } from '../core/home.ts';
import { teamPlace } from '../delivery/places.ts';
import { approvalCleared } from '../register/approval.ts';
import type { Task } from '../register/fold.ts';
import type { TaskElsewhere } from '../register/tree.ts';
import type { KeptRule } from '../rules/pack.ts';
import type { TeamRules } from '../rules/team-rules.ts';
import type { Checked } from './team-create.ts';

/**
 * Detaching a child team from its tree, so it runs as a root team of its own (T5469): `team import` plans it for
 * each team whose parent did not come along (T5476). This module plans it from what the caller read; it reads and
 * writes nothing itself. What the team took from the teams above it is written into its own config and rules, so it
 * runs as it did: each role a team above held goes to one of its own sessions, the account's week keys it inherited
 * are written with the values it read, the rules and kept rules above it are copied, and `team.detached` records
 * the parent it left, the id its numbering goes on from and the ids of the tree its tasks still name.
 */

/** The team that leaves its tree, as read before the detach. */
export interface DetachingTeam {
  readonly team: string;
  /** Its config as parsed with the account's week keys of the team above, so `budget` holds what it runs with. */
  readonly config: KitConfig;
  /** The config's JSON in this teamrig's format, which the detach writes back changed. */
  readonly record: JsonRecord;
  readonly paths: Pick<TeamPaths, 'home' | 'state'>;
  readonly roster: Roster;
}

/** What the team's tree holds that the detach reads. */
export interface DetachTree {
  /** The rules.md of each team above it, root first (`readTeamRules` without its own team's). */
  readonly rulesAbove: readonly TeamRules[];
  /** The kept local rules of each team above it (`keptRulesAboveOf`). */
  readonly keptAbove: readonly KeptRule[];
  /** The team's own working set. */
  readonly tasks: ReadonlyMap<string, Task>;
  /** The tasks every other register of the tree holds. */
  readonly elsewhere: ReadonlyMap<string, TaskElsewhere>;
  /** The highest task number the tree has issued. */
  readonly highest: number;
}

export interface DetachChoices {
  /** Who takes each role a team above holds; a role left out goes to the team's lead. */
  readonly roles: Partial<Record<AncestorRole, string>>;
  /** The day of the detach, YYYY-MM-DD on the team's clock, for the heading of the rules it copies. */
  readonly day: string;
}

/** A role a team above held, and the team's own session that takes it. */
export interface RoleMove {
  readonly role: AncestorRole;
  readonly from: string;
  readonly to: string;
}

/** How a task of another team of the tree names one of the detached team's tasks or sessions. */
export interface LeftBehindLink {
  readonly team: string;
  readonly task: string;
  readonly kind: 'after' | 'waits' | 'decision' | 'approval';
  /** The task id or the `<team>/<id>` session it names. */
  readonly on: string;
}

export interface DetachPlan {
  readonly team: string;
  /** The team's config as the detach writes it. */
  readonly config: JsonRecord;
  readonly detached: TeamDetached;
  /** The text to append to the team's rules.md: the rules of each team above under a dated heading; '' for none. */
  readonly rulesAppend: string;
  readonly rolesMoved: readonly RoleMove[];
  /** The account's week keys written with the values the team read from above. */
  readonly budgetWritten: readonly string[];
  /** The `delivery.dir` dropped, as it is outside the team's folder; undefined when kept or unset. */
  readonly deliveryDropped: string | undefined;
  /** How many kept rules of the teams above it copies into its `ruleConflicts`. */
  readonly keptCopied: number;
  /** Other teams' tasks that name the team's tasks or sessions, which point across the border from then on. */
  readonly leftBehind: readonly LeftBehindLink[];
}

function ok<T>(value: T): Checked<T> {
  return { ok: true, value };
}

function fail<T>(problem: string): Checked<T> {
  return { ok: false, problem };
}

/** The `<team>/<id>` session `who` names on another team than `team`; undefined for one of `team`'s own. */
function heldElsewhere(who: string, team: string): string | undefined {
  const address = splitAddress(who);
  return address?.team !== undefined && address.team !== team ? who : undefined;
}

/** Each role a team above holds, given to the session `choices` names, else the lead; a problem for a bad choice. */
function roleMovesOf(team: DetachingTeam, choices: DetachChoices): Checked<RoleMove[]> {
  const lead = team.roster.holderOf('lead') ?? team.roster.ids[0];
  const moves: RoleMove[] = [];
  for (const role of ANCESTOR_ROLES) {
    const holder = team.config.roles[role];
    const chosen = choices.roles[role];
    const from = holder === undefined ? undefined : heldElsewhere(holder, team.team);
    if (from === undefined) {
      if (chosen !== undefined) {
        return fail(`team ${team.team}'s ${role} is ${holder ?? 'unset'}, no team above's; it has no role to take`);
      }
      continue;
    }
    const to = chosen ?? lead;
    if (to === undefined || !team.roster.ids.includes(to)) {
      return fail(`${to ?? 'no session'} is not a session of team ${team.team} (sessions: ${team.roster.describe()}); name one to take its ${role}`);
    }
    moves.push({ role, from, to });
  }
  return ok(moves);
}

/**
 * The own tasks waiting on a decision or an approval of a session on another team, which no session of its own can
 * give. One already approved still blocks, and says so with what to do (T6781): a detached team's leaders no longer
 * count that session's approval, and an import clears every answer (its `imported` event), so the task would wait on
 * a session it can no longer reach.
 */
function blockedWaitsOf(team: string, tasks: ReadonlyMap<string, Task>): string[] {
  return [...tasks.values()].flatMap((task) =>
    task.waits.flatMap((wait) => {
      if ((wait.kind !== 'decision' && wait.kind !== 'approval') || heldElsewhere(wait.who, team) === undefined) {
        return [];
      }
      const named = `${task.id} waits on ${wait.kind}:${wait.who}`;
      return approvalCleared(task, wait)
        ? [`${named}, approved there, but no approval crosses: use it first, or set ${task.id} waiting on a session of team ${team}`]
        : [named];
    }),
  );
}

/** The task ids a task runs after or waits on. */
function linkedIds(task: Task): string[] {
  return [...task.after, ...task.waits.flatMap((wait) => (wait.kind === 'task' ? [wait.id] : []))];
}

/** The ids the own tasks name that another register of the tree holds, in number order. */
function awayOf(tree: DetachTree): string[] {
  const named = new Set([...tree.tasks.values()].flatMap(linkedIds).filter((id) => !tree.tasks.has(id) && tree.elsewhere.has(id)));
  return [...named].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/** Other teams' tasks that run after or wait on an own task, or wait on an own session's decision or approval. */
function leftBehindOf(team: string, tree: DetachTree): LeftBehindLink[] {
  return [...tree.elsewhere.values()].flatMap(({ team: holder, task }) => {
    const after = task.after.filter((id) => tree.tasks.has(id)).map((on): LeftBehindLink => ({ team: holder, task: task.id, kind: 'after', on }));
    const waits = task.waits.flatMap((wait): LeftBehindLink[] => {
      if (wait.kind === 'task') {
        return tree.tasks.has(wait.id) ? [{ team: holder, task: task.id, kind: 'waits', on: wait.id }] : [];
      }
      if (wait.kind === 'decision' || wait.kind === 'approval') {
        return splitAddress(wait.who)?.team === team ? [{ team: holder, task: task.id, kind: wait.kind, on: wait.who }] : [];
      }
      return [];
    });
    return [...after, ...waits];
  });
}

/** `record` without `key`. */
function without(record: JsonRecord, key: string): JsonRecord {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

/**
 * The account's week keys the team read from above (its own budget block leaves them unset and the value it runs
 * with is not what it would read as a root team), as the values it runs with.
 */
function inheritedBudgetOf(team: DetachingTeam): [string, unknown][] {
  const own = recordField(team.record, 'budget') ?? {};
  const alone = parseConfig(team.record).config.budget;
  return ACCOUNT_BUDGET_KEYS.flatMap((key): [string, unknown][] => {
    const value = team.config.budget[key];
    if (Object.hasOwn(own, key) || value === undefined || JSON.stringify(value) === JSON.stringify(alone[key])) {
      return [];
    }
    return [[key, value]];
  });
}

/** The team's `delivery.dir` when it resolves outside the team's own folder, as a split leaves a child's. */
function outsideDeliveryOf(team: DetachingTeam): string | undefined {
  const dir = recordField(team.record, 'delivery')?.['dir'];
  if (typeof dir !== 'string') {
    return undefined;
  }
  const inside = relative(team.paths.home, teamPlace(team.paths, dir));
  return inside.startsWith('..') || isAbsolute(inside) ? dir : undefined;
}

/** The team's kept rules, then each kept rule above it that it lacks (same file and text), without its team tag. */
function keptRulesOf(record: JsonRecord, above: readonly KeptRule[]): { list: unknown[]; copied: number } {
  const ownRaw = record['ruleConflicts'];
  const own: unknown[] = Array.isArray(ownRaw) ? ownRaw : [];
  const key = (file: unknown, text: unknown): string => JSON.stringify([file, text]);
  const seen = new Set(own.filter(isRecord).map((rule) => key(rule['file'], rule['text'])));
  const copied = above.flatMap((rule): JsonRecord[] => {
    const id = key(rule.file, rule.text);
    if (seen.has(id)) {
      return [];
    }
    seen.add(id);
    return [{ file: rule.file, text: rule.text, rule: rule.rule, wins: rule.wins, ...(rule.reason === undefined ? {} : { reason: rule.reason }) }];
  });
  return { list: [...own, ...copied], copied: copied.length };
}

/** The rules of each team above, under a dated heading each, to append to the team's rules.md; '' for none. */
function rulesAppendOf(rules: readonly TeamRules[], day: string): string {
  return rules
    .flatMap(({ ancestor, text }) => (ancestor === undefined || text.trim() === '' ? [] : [`## Rules kept from team ${ancestor} at detach, ${day}\n\n${text.trim()}\n`]))
    .join('\n');
}

/**
 * Plans detaching `team` from its tree. Refused: a root team, a role choice that is no session of the team or names a
 * role no team above holds, an own task waiting on a decision or an approval of another team's session (resolve it
 * first, as `team split` refuses), and a config the detach would break.
 */
export function planTeamDetach(team: DetachingTeam, tree: DetachTree, choices: DetachChoices): Checked<DetachPlan> {
  const parent = team.config.team?.parent;
  if (parent === undefined) {
    return fail(`team ${team.team} has no parent; it is a root team already`);
  }
  const moves = roleMovesOf(team, choices);
  if (!moves.ok) {
    return moves;
  }
  const blocked = blockedWaitsOf(team.team, tree.tasks);
  if (blocked.length > 0) {
    return fail(`team ${team.team}'s tasks wait on sessions it leaves behind; resolve them first: ${blocked.join('; ')}`);
  }
  const detached: TeamDetached = { from: parent, firstId: tree.highest + 1, away: awayOf(tree) };
  const budget = inheritedBudgetOf(team);
  const dropped = outsideDeliveryOf(team);
  const kept = keptRulesOf(team.record, tree.keptAbove);
  const delivery = recordField(team.record, 'delivery');
  const config: JsonRecord = {
    ...team.record,
    team: { ...without(recordField(team.record, 'team') ?? {}, 'parent'), detached },
    roles: { ...(recordField(team.record, 'roles') ?? {}), ...Object.fromEntries(moves.value.map((move) => [move.role, move.to])) },
    ...(budget.length === 0 ? {} : { budget: { ...(recordField(team.record, 'budget') ?? {}), ...Object.fromEntries(budget) } }),
    ...(delivery === undefined || dropped === undefined ? {} : { delivery: without(delivery, 'dir') }),
    ...(kept.copied === 0 ? {} : { ruleConflicts: kept.list }),
  };
  const [issue] = parseConfig(config).issues;
  if (issue !== undefined) {
    return fail(`team ${team.team}'s config would break its schema at ${issue.path}: ${issue.message}`);
  }
  return ok({
    team: team.team,
    config,
    detached,
    rulesAppend: rulesAppendOf(tree.rulesAbove, choices.day),
    rolesMoved: moves.value,
    budgetWritten: budget.map(([key]) => key),
    deliveryDropped: dropped,
    keptCopied: kept.copied,
    leftBehind: leftBehindOf(team.team, tree),
  });
}

/** At most this many ids a dry-run line lists before it counts the rest. */
const LISTED_IDS = 10;

function listed(ids: readonly string[]): string {
  const shown = ids.slice(0, LISTED_IDS).join(', ');
  return ids.length > LISTED_IDS ? `${shown} and ${ids.length - LISTED_IDS} more` : shown;
}

/** The dry-run lines of a detach plan, as `team import` prints them for each team it makes a root team. */
export function detachLines(plan: DetachPlan): string[] {
  const { team, detached } = plan;
  const lines = [`team ${team} leaves team ${detached.from} and becomes a root team; its task ids go on from T${detached.firstId}`];
  for (const move of plan.rolesMoved) {
    lines.push(`  ${move.role}: ${move.from} -> ${move.to}`);
  }
  if (plan.budgetWritten.length > 0) {
    lines.push(`  budget keys written with the values read from above: ${plan.budgetWritten.join(', ')}`);
  }
  if (plan.deliveryDropped !== undefined) {
    lines.push(`  delivery.dir ${plan.deliveryDropped} dropped: it is outside the team's folder, so the team keeps its own`);
  }
  if (plan.rulesAppend !== '') {
    lines.push(`  rules of the teams above appended to its rules.md (${plan.rulesAppend.length} characters)`);
  }
  if (plan.keptCopied > 0) {
    lines.push(`  kept rules copied from the teams above: ${plan.keptCopied}`);
  }
  if (detached.away.length > 0) {
    lines.push(`  ids its tasks name in other registers, read as unknown from then on: ${listed(detached.away)}`);
  }
  for (const link of plan.leftBehind) {
    lines.push(`  left behind: team ${link.team}'s ${link.task} ${linkText(link)}`);
  }
  return lines;
}

/** How a dry-run line says what a left-behind task names. */
function linkText(link: LeftBehindLink): string {
  switch (link.kind) {
    case 'after':
      return `runs after ${link.on}`;
    case 'waits':
      return `waits on ${link.on}`;
    case 'decision':
    case 'approval':
      return `waits on ${link.kind}:${link.on}`;
  }
}
