import { parseConfig } from "../config/parse.js";
import { ACCOUNT_BUDGET_KEYS } from "../config/types.js";
import { isRecord } from "../core/guards.js";
const BUDGET = 'budget';
/** The dotted name of a week key, as the dry run prints it and `--drop-keys` takes it. */
export function suppliedKeyPath(key) {
    return `${BUDGET}.${key}`;
}
/** The week key a dotted name means, or undefined for a name that is none. */
function suppliedKeyOf(path) {
    return ACCOUNT_BUDGET_KEYS.find((key) => suppliedKeyPath(key) === path);
}
/** Whether the import hangs `team` under a parent other than its bundled one. */
export function isReparented(team) {
    return team.parent !== undefined && team.parent !== team.bundleParent;
}
/** `record` with `keys` gone from its budget block, the block itself gone when nothing is left in it. */
export function withoutBudgetKeys(record, keys) {
    const budget = record[BUDGET];
    if (keys.length === 0 || !isRecord(budget)) {
        return record;
    }
    const kept = Object.fromEntries(Object.entries(budget).filter(([key]) => !keys.some((dropped) => dropped === key)));
    const rest = Object.fromEntries(Object.entries(record).filter(([key]) => key !== BUDGET));
    return Object.keys(kept).length === 0 ? rest : { ...rest, [BUDGET]: kept };
}
/** The `--drop-keys` of each team, checked: a team the bundle holds, hung under a new parent, and real key names. */
function dropsOf(input, refuse) {
    const byName = new Map(input.plan.teams.map((team) => [team.name, team]));
    const drops = new Map();
    for (const [name, paths] of input.drops) {
        const team = byName.get(name);
        if (team === undefined) {
            refuse(`--drop-keys ${name}`, 'names a team the bundle does not hold');
            continue;
        }
        if (!isReparented(team)) {
            refuse(`--drop-keys ${name}`, 'names a team the import does not hang under a new parent; only such a team has keys a new parent would supply');
            continue;
        }
        const keys = [];
        for (const path of paths) {
            const key = suppliedKeyOf(path);
            if (key === undefined) {
                refuse(`--drop-keys ${name}=${path}`, `is no key of the account's week: ${ACCOUNT_BUDGET_KEYS.map(suppliedKeyPath).join(', ')}`);
            }
            else {
                keys.push(key);
            }
        }
        drops.set(name, keys);
    }
    return drops;
}
/** The keys `own` sets that `above` would supply: none when the team names another account, whose week it reads. */
function suppliedOf(own, above, dropped) {
    const account = own['account'];
    if (typeof account === 'string' && account !== above.account) {
        return [];
    }
    return ACCOUNT_BUDGET_KEYS.flatMap((key) => {
        const parentValue = above[key];
        if (!Object.hasOwn(own, key) || parentValue === undefined) {
            return [];
        }
        return [{ key, own: own[key], parentValue, dropped: dropped.includes(key) }];
    });
}
/**
 * The supply of each team the import hangs under a new parent, its kept config read there; a dropped key its new
 * parent would not supply, and a config that does not read in its new place, refuse the import.
 */
export function checkParentSupplies(input, refuse) {
    const drops = dropsOf(input, refuse);
    const byName = new Map(input.plan.teams.map((team) => [team.name, team]));
    const placed = new Map();
    // A team's week keys as they will read here: a team already here as read, one made root as its detach writes it,
    // any other over its parent's here, without the keys dropped from it.
    const budgetOf = (name, depth) => {
        const team = byName.get(name);
        if (team === undefined) {
            return input.budgetsHere.get(name);
        }
        if (placed.has(name) || depth > byName.size) {
            return placed.get(name);
        }
        const detach = input.detaches.find((planned) => planned.team === name);
        const record = input.records.get(name);
        const above = team.parent === undefined ? undefined : budgetOf(team.parent, depth + 1);
        const read = detach !== undefined ? detach.config : record === undefined ? undefined : withoutBudgetKeys(record, drops.get(name) ?? []);
        const budget = read === undefined ? undefined : parseConfig(read, above).config.budget;
        placed.set(name, budget);
        return budget;
    };
    return input.plan.teams.filter(isReparented).flatMap((team) => {
        const record = input.records.get(team.name);
        if (record === undefined) {
            return [];
        }
        const above = budgetOf(team.parent, 0);
        const dropped = drops.get(team.name) ?? [];
        const own = record[BUDGET];
        const keys = above === undefined || !isRecord(own) ? [] : suppliedOf(own, above, dropped);
        for (const key of dropped.filter((name) => !keys.some((supplied) => supplied.key === name))) {
            refuse(`--drop-keys ${team.name}=${suppliedKeyPath(key)}`, `is no key ${team.name} sets that ${team.parent} would supply`);
        }
        // An issue the config has in its old place is refused by the config check already: only what its new place adds is new.
        const before = new Set(parseConfig(record, input.budgetsBefore.get(team.name)).issues.map((issue) => `${issue.path}: ${issue.message}`));
        for (const issue of parseConfig(withoutBudgetKeys(record, dropped), above).issues.filter((found) => !before.has(`${found.path}: ${found.message}`))) {
            refuse(`team ${team.name}`, `under ${team.parent} its config would not read at ${issue.path}: ${issue.message}`);
        }
        return keys.length === 0 ? [] : [{ team: team.name, parent: team.parent, keys }];
    });
}
