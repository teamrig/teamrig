import { join } from 'node:path';
import { OWNER_GATED_KEYS } from "../config/owner-gated.js";
import { parseConfig } from "../config/parse.js";
import { Roster } from "../config/roster.js";
import { unknownConfigKeys } from "../config/unknown-keys.js";
import { isRecord } from "../core/guards.js";
import { parseObject } from "../core/jsonl.js";
import { shortSha256 } from "../register/hand-step.js";
import { layoutPaths, MissingSegmentError, readWorkingSet } from "../register/layout.js";
import { planTeamDetach } from "../setup/team-detach.js";
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAbovePath, bundleFilePath } from "./bundle-format.js";
import { checkParentSupplies } from "./parent-supply.js";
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
/** Whether `record` holds a value at `keyPath`. */
function holds(record, keyPath) {
    let at = record;
    for (const step of keyPath) {
        at = isRecord(at) ? at[step] : undefined;
    }
    return at !== undefined;
}
/** The owner-gated keys `record` sets, dotted, in the gate list's order. */
function gatedKeysOf(record) {
    return OWNER_GATED_KEYS.filter((keyPath) => holds(record, keyPath)).map((keyPath) => keyPath.join('.'));
}
/** Each team's config JSON from the plan, the team refused when it has none or it is no JSON object. */
function recordsOf(plan, refuse) {
    const records = new Map();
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
function isOfContext(path) {
    return /^(budget|ruleConflicts)\b/.test(path);
}
/**
 * The context of each team above that stayed behind, by team, read by the config's own reader and refused as a config
 * is: no JSON object, a key the schema does not describe, a value this teamrig cannot read. It holds no sessions or
 * roles, so what the reader says of those is no fault of the file. A team whose context was left out has none.
 */
function aboveContextsOf(plan, schema, refuse) {
    const contexts = new Map();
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
function checkConfig(team, record, above, schema, refuse) {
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
function checkConfigs(input, contexts, refuse) {
    const records = recordsOf(input.plan, refuse);
    const byName = new Map(input.plan.teams.map((team) => [team.name, team]));
    const checked = new Map();
    const visit = (team, depth) => {
        const done = checked.get(team.name);
        const record = records.get(team.name);
        if (done !== undefined || record === undefined || depth > byName.size) {
            return done;
        }
        const parent = team.bundleParent === undefined ? undefined : byName.get(team.bundleParent);
        const left = team.bundleParent === undefined ? undefined : contexts.get(team.bundleParent);
        const budgetAbove = parent === undefined ? left?.budget : visit(parent, depth + 1)?.config.budget;
        const config = checkConfig(team, record, budgetAbove, input.schema, refuse);
        const imported = { team: team.name, config, record, budgetAbove, gatedKeys: gatedKeysOf(record) };
        checked.set(team.name, imported);
        return imported;
    };
    return input.plan.teams.flatMap((team) => {
        const imported = visit(team, 0);
        return imported === undefined ? [] : [imported];
    });
}
/** A team's register files, read from the plan at their paths in the team's folder. */
function planFilesOf(plan, team) {
    return {
        read: (path) => Promise.resolve(plan.files.find((file) => file.team === team && file.path === path)?.text),
    };
}
/** Each checked team's working set, by team; a team whose register names a segment the bundle lacks is refused. */
async function tasksOf(plan, configs, refuse) {
    const tasks = new Map();
    for (const { team } of configs) {
        try {
            tasks.set(team, (await readWorkingSet(planFilesOf(plan, team), layoutPaths(EVENTS_PATH))).state.tasks);
        }
        catch (error) {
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
function ancestorsOf(team, plan) {
    const parents = new Map([
        ...plan.above.map(({ name, parent }) => [name, parent]),
        ...plan.teams.map(({ name, bundleParent }) => [name, bundleParent]),
    ]);
    const above = [];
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
function rulesAboveOf(above, plan) {
    return above.flatMap((ancestor) => {
        const file = plan.files.find((planned) => planned.team === ancestor && planned.path === RULES_PATH);
        if (file?.text !== undefined) {
            return [{ ancestor, path: file.target, text: file.text }];
        }
        const left = plan.above.find(({ name }) => name === ancestor)?.rules;
        return left === undefined ? [] : [{ ancestor, path: bundleAbovePath(ancestor, ABOVE_RULES), text: left }];
    });
}
/** The kept rules of each team above, tagged with the team that kept it. */
function keptAboveOf(above, keptOf) {
    return above.flatMap((ancestor) => keptOf(ancestor).map((rule) => ({ ...rule, team: ancestor })));
}
/** Every other checked team's tasks, by id, with the team that holds each. */
function elsewhereOf(team, tasks) {
    const elsewhere = new Map();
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
function checkDetaches(input, configs, contexts, tasks, refuse) {
    const { plan } = input;
    const byTeam = new Map(configs.map((config) => [config.team, config]));
    const keptOf = (team) => (byTeam.get(team)?.config ?? contexts.get(team))?.ruleConflicts ?? [];
    const madeRoot = plan.teams.filter((team) => team.madeRoot && byTeam.has(team.name));
    return madeRoot.flatMap((team) => {
        const imported = byTeam.get(team.name);
        const own = tasks.get(team.name);
        if (imported === undefined || own === undefined) {
            return [];
        }
        const above = ancestorsOf(team, plan);
        const detaching = {
            team: team.name,
            config: imported.config,
            record: imported.record,
            paths: { home: team.folder, state: join(team.folder, 'state') },
            roster: new Roster(imported.config, team.name),
        };
        const tree = {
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
function binaryTextFilesOf(plan, refuse) {
    const read = new Set([CONFIG_PATH, RULES_PATH, EVENTS_PATH]);
    for (const file of plan.files) {
        if (file.text === undefined && read.has(file.path)) {
            refuse(bundleFilePath(file.team, file.path), 'is no text, but teamrig reads it as text');
        }
    }
}
/** The checks of an import plan: every refusal at once, so a dry run lists all that stops the import. */
export async function checkImport(input) {
    const refusals = [];
    const refuse = (subject, reason) => {
        refusals.push({ subject, reason });
    };
    binaryTextFilesOf(input.plan, refuse);
    const contexts = aboveContextsOf(input.plan, input.schema, refuse);
    const configs = checkConfigs(input, contexts, refuse);
    const tasks = await tasksOf(input.plan, configs, refuse);
    const detaches = checkDetaches(input, configs, contexts, tasks, refuse);
    const supplies = checkParentSupplies({
        plan: input.plan,
        records: new Map(configs.map((config) => [config.team, config.record])),
        detaches,
        budgetsBefore: new Map(configs.map((config) => [config.team, config.budgetAbove])),
        budgetsHere: input.budgetsHere ?? new Map(),
        drops: input.drops ?? new Map(),
    }, refuse);
    return { configs, detaches, supplies, uncarried: uncarriedOf(tasks), refusals };
}
/**
 * What of each task stays behind (design section 2): an audit pins a hand step file's bytes, which the token
 * rewrite changes, so the step is audited again here; an open owner card, a security verdict, an owner decision and an
 * approval not yet used were given on the old machine. The import writes none of them, and its dry run lists each.
 * A verdict and a decision are listed with no card too: a status change drops the card but keeps the verdict, and a
 * card set again with the same text would pass the security gate on the old reviewer's read (T6023 C4).
 */
function uncarriedOf(tasks) {
    return [...tasks].flatMap(([team, held]) => [...held.values()].flatMap((task) => [
        ...task.audits.map((audit) => ({ team, task: task.id, kind: 'audit', detail: `${audit.path} at ${shortSha256(audit.sha256)}` })),
        ...(task.card === null ? [] : [{ team, task: task.id, kind: 'owner card', detail: task.card.question }]),
        ...(task.securityVerdict === null
            ? []
            : [{ team, task: task.id, kind: 'security verdict', detail: `by ${task.securityVerdict.by} at ${task.securityVerdict.at}` }]),
        ...(task.decided === null
            ? []
            : [
                {
                    team,
                    task: task.id,
                    kind: task.decided.of === undefined ? 'owner decision' : 'leader decision',
                    detail: `${task.decided.of === undefined ? '' : `${task.decided.of}'s, `}recorded by ${task.decided.by} at ${task.decided.at}`,
                },
            ]),
        ...(task.answer === null ? [] : [{ team, task: task.id, kind: 'approval', detail: `${task.answer.verdict} by ${task.answer.by} at ${task.answer.at}` }]),
    ]));
}
