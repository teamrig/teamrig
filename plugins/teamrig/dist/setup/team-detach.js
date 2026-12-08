import { isAbsolute, relative } from 'node:path';
import { parseConfig } from "../config/parse.js";
import { ANCESTOR_ROLES } from "../config/roster.js";
import { ACCOUNT_BUDGET_KEYS } from "../config/types.js";
import { splitAddress } from "../core/address.js";
import { isRecord, recordField } from "../core/guards.js";
import { teamPlace } from "../delivery/places.js";
import { approvalCleared } from "../register/approval.js";
function ok(value) {
    return { ok: true, value };
}
function fail(problem) {
    return { ok: false, problem };
}
/** The `<team>/<id>` session `who` names on another team than `team`; undefined for one of `team`'s own. */
function heldElsewhere(who, team) {
    const address = splitAddress(who);
    return address?.team !== undefined && address.team !== team ? who : undefined;
}
/** Each role a team above holds, given to the session `choices` names, else the lead; a problem for a bad choice. */
function roleMovesOf(team, choices) {
    const lead = team.roster.holderOf('lead') ?? team.roster.ids[0];
    const moves = [];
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
function blockedWaitsOf(team, tasks) {
    return [...tasks.values()].flatMap((task) => task.waits.flatMap((wait) => {
        if ((wait.kind !== 'decision' && wait.kind !== 'approval') || heldElsewhere(wait.who, team) === undefined) {
            return [];
        }
        const named = `${task.id} waits on ${wait.kind}:${wait.who}`;
        return approvalCleared(task, wait)
            ? [`${named}, approved there, but no approval crosses: use it first, or set ${task.id} waiting on a session of team ${team}`]
            : [named];
    }));
}
/** The task ids a task runs after or waits on. */
function linkedIds(task) {
    return [...task.after, ...task.waits.flatMap((wait) => (wait.kind === 'task' ? [wait.id] : []))];
}
/** The ids the own tasks name that another register of the tree holds, in number order. */
function awayOf(tree) {
    const named = new Set([...tree.tasks.values()].flatMap(linkedIds).filter((id) => !tree.tasks.has(id) && tree.elsewhere.has(id)));
    return [...named].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}
/** Other teams' tasks that run after or wait on an own task, or wait on an own session's decision or approval. */
function leftBehindOf(team, tree) {
    return [...tree.elsewhere.values()].flatMap(({ team: holder, task }) => {
        const after = task.after.filter((id) => tree.tasks.has(id)).map((on) => ({ team: holder, task: task.id, kind: 'after', on }));
        const waits = task.waits.flatMap((wait) => {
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
function without(record, key) {
    return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}
/**
 * The account's week keys the team read from above (its own budget block leaves them unset and the value it runs
 * with is not what it would read as a root team), as the values it runs with.
 */
function inheritedBudgetOf(team) {
    const own = recordField(team.record, 'budget') ?? {};
    const alone = parseConfig(team.record).config.budget;
    return ACCOUNT_BUDGET_KEYS.flatMap((key) => {
        const value = team.config.budget[key];
        if (Object.hasOwn(own, key) || value === undefined || JSON.stringify(value) === JSON.stringify(alone[key])) {
            return [];
        }
        return [[key, value]];
    });
}
/** The team's `delivery.dir` when it resolves outside the team's own folder, as a split leaves a child's. */
function outsideDeliveryOf(team) {
    const dir = recordField(team.record, 'delivery')?.['dir'];
    if (typeof dir !== 'string') {
        return undefined;
    }
    const inside = relative(team.paths.home, teamPlace(team.paths, dir));
    return inside.startsWith('..') || isAbsolute(inside) ? dir : undefined;
}
/** The team's kept rules, then each kept rule above it that it lacks (same file and text), without its team tag. */
function keptRulesOf(record, above) {
    const ownRaw = record['ruleConflicts'];
    const own = Array.isArray(ownRaw) ? ownRaw : [];
    const key = (file, text) => JSON.stringify([file, text]);
    const seen = new Set(own.filter(isRecord).map((rule) => key(rule['file'], rule['text'])));
    const copied = above.flatMap((rule) => {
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
function rulesAppendOf(rules, day) {
    return rules
        .flatMap(({ ancestor, text }) => (ancestor === undefined || text.trim() === '' ? [] : [`## Rules kept from team ${ancestor} at detach, ${day}\n\n${text.trim()}\n`]))
        .join('\n');
}
/**
 * Plans detaching `team` from its tree. Refused: a root team, a role choice that is no session of the team or names a
 * role no team above holds, an own task waiting on a decision or an approval of another team's session (resolve it
 * first, as `team split` refuses), and a config the detach would break.
 */
export function planTeamDetach(team, tree, choices) {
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
    const detached = { from: parent, firstId: tree.highest + 1, away: awayOf(tree) };
    const budget = inheritedBudgetOf(team);
    const dropped = outsideDeliveryOf(team);
    const kept = keptRulesOf(team.record, tree.keptAbove);
    const delivery = recordField(team.record, 'delivery');
    const config = {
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
function listed(ids) {
    const shown = ids.slice(0, LISTED_IDS).join(', ');
    return ids.length > LISTED_IDS ? `${shown} and ${ids.length - LISTED_IDS} more` : shown;
}
/** The dry-run lines of a detach plan, as `team import` prints them for each team it makes a root team. */
export function detachLines(plan) {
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
function linkText(link) {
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
