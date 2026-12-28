import { isDeepStrictEqual } from 'node:util';
import { settingValueOf } from "../config/setting-edit.js";
import { isOwnerSettable } from "../config/settings.js";
/** The holder word a grant to every session of the team signs, and that `serviceRoles` holds as its holders. */
const TEAM_HOLDER = 'team';
/**
 * The key enrolment itself writes, before any key is pinned that could sign it, so no act can account for it. Left to
 * the proof's own state: each act is verified against the pins, whatever adapter signed it. Once an act sets it, it is
 * compared as any other key.
 */
const ENROLMENT_KEY = 'owner.proof.adapter';
/** Folds the acts as granted() and revoked() change the roles, so the signed state is what the commands wrote. */
function signedOf(changes) {
    const settings = new Map();
    const roles = new Map();
    for (const change of changes) {
        switch (change.kind) {
            case 'settings':
                for (const set of change.sets)
                    settings.set(set.path, set.text);
                break;
            case 'grant': {
                const role = roles.get(change.role) ?? { holders: new Set(), commands: new Set() };
                if (change.holder === TEAM_HOLDER)
                    role.holders.clear();
                role.holders.add(change.holder);
                for (const command of change.commands)
                    role.commands.add(command);
                roles.set(change.role, role);
                break;
            }
            case 'revoke': {
                const role = roles.get(change.role);
                if (change.holder === undefined || role === undefined) {
                    roles.delete(change.role);
                    break;
                }
                role.holders.delete(change.holder);
                if (role.holders.size === 0)
                    roles.delete(change.role);
                break;
            }
        }
    }
    return { settings, roles };
}
function shown(value) {
    return value === undefined ? 'unset' : JSON.stringify(value);
}
/** The value a signed text gives the row, or undefined when it no longer reads as one (the schema changed since). */
function expectedOf(row, text) {
    if (text === undefined)
        return { value: row.default };
    const typed = settingValueOf(row, text);
    return typed.ok ? { value: typed.value } : undefined;
}
function settingFindings(rows, settings) {
    const findings = [];
    for (const row of rows) {
        if (!isOwnerSettable(row))
            continue;
        const expected = settings.has(row.path) ? expectedOf(row, settings.get(row.path)) : undefined;
        if (expected !== undefined) {
            if (!isDeepStrictEqual(row.value, expected.value)) {
                findings.push({ target: row.path, text: `${row.path} is ${shown(row.value)}, but the owner's key last signed ${shown(expected.value)}` });
            }
            continue;
        }
        if (!row.isDefault && row.path !== ENROLMENT_KEY) {
            findings.push({ target: row.path, text: `${row.path} is ${shown(row.value)}, which no act the owner's key signed set` });
        }
    }
    return findings;
}
/** A holder or command the owner took away by hand is less permission, so only what the config holds beyond the signed is found. */
function roleFindings(roles, signed) {
    const findings = [];
    for (const [name, role] of Object.entries(roles)) {
        const granted = signed.get(name);
        const holders = role.holders === TEAM_HOLDER ? [TEAM_HOLDER] : role.holders;
        for (const holder of holders) {
            if (granted?.holders.has(holder) === true)
                continue;
            findings.push({ target: roleHolderTarget(name, holder), text: `${holder} holds the service role ${name}, which no act the owner's key signed granted` });
        }
        for (const command of role.commands) {
            if (granted?.commands.has(command) === true)
                continue;
            findings.push({ target: roleCommandTarget(name, command), text: `the service role ${name} runs ${command}, which no act the owner's key signed granted` });
        }
    }
    return findings;
}
/** The target for a whole service role, which a revoke changes and a signed act missing from the log may have changed. */
export function roleTarget(name) {
    return `serviceRoles.${name}`;
}
/** The finding's target for a holder of a role: a session id, or `team` for every session. */
export function roleHolderTarget(name, holder) {
    return `${roleTarget(name)}.holders.${holder}`;
}
/** The finding's target for a command a role runs. */
export function roleCommandTarget(name, command) {
    return `${roleTarget(name)}.commands.${command}`;
}
/** The changes oldest first by when each was signed; acts signed at one instant keep the order given. */
export function bySignedTime(dated) {
    return dated.toSorted((a, b) => (a.issuedAt === b.issuedAt ? 0 : a.issuedAt < b.issuedAt ? -1 : 1)).map((entry) => entry.change);
}
/** The parts of the config a change is about: each key it sets, or its whole service role. */
export function targetsOf(change) {
    return change.kind === 'settings' ? change.sets.map((set) => set.path) : [roleTarget(change.role)];
}
function sameSetting(path, a, b) {
    return a.settings.has(path) === b.settings.has(path) && a.settings.get(path) === b.settings.get(path);
}
/**
 * The targets whose signed state differs once the acts the log no longer holds are put back in their place: what
 * those missing acts still decide. An act the owner has since signed past decides nothing, so it gives no target. The
 * missing acts are weighed together, as two that say the same would each hide the other's loss.
 */
export function rolledBackTargets(verified, missing) {
    const held = signedOf(bySignedTime(verified));
    const whole = signedOf(bySignedTime([...verified, ...missing]));
    const targets = new Set();
    for (const path of new Set([...held.settings.keys(), ...whole.settings.keys()])) {
        if (!sameSetting(path, held, whole))
            targets.add(path);
    }
    for (const name of new Set([...held.roles.keys(), ...whole.roles.keys()])) {
        if (!isDeepStrictEqual(held.roles.get(name), whole.roles.get(name)))
            targets.add(roleTarget(name));
    }
    return targets;
}
/** Every owner-settable key and service role grant the signed acts do not account for, keys first, in schema order. */
export function ownerGateFindings(input) {
    const signed = signedOf(input.changes);
    return [...(input.rows === undefined ? [] : settingFindings(input.rows, signed.settings)), ...roleFindings(input.roles, signed.roles)];
}
