import { isDeepStrictEqual } from 'node:util';
import { describeRole, granted, heldSo, revoked, revokedSo } from "../../config/service-role-edits.js";
import { KIT_NAME } from "../../core/home.js";
import { roleCommandTarget, roleHolderTarget, roleTarget } from "../../owner-acts/gate-check.js";
import { isServiceCommand, SERVICE_COMMAND_REACH, SERVICE_COMMANDS } from "../../permissions/service-commands.js";
import { refuseUnlessPerson } from "../agent-run.js";
import { noPositionals, onePositional, UsageError } from "../args.js";
import { listOf } from "../inputs.js";
import { checkedNextConfig, checkedWholeConfig, configFileJson, configLockOf, openTeamKit, requireConfig, rosterOf, sessionIdOf } from "../kit.js";
import { teamUnsignedTargets } from "../owner-gate-check.js";
import { proveOwnerAct, proveRefusalText, recordOwnerAct, teamProofState } from "../owner-proof-act.js";
import { EXIT, RefusedError } from "../runtime.js";
import { rewriteInstalledLines } from "./automode.js";
/**
 * `roles grant`, `roles revoke` and `roles list` (T2984): the team's service roles, each the teamrig commands for an
 * outside service its holders may run past every permission check from their own tab. A grant is a permission change,
 * an owner gate: teamrig's guard asks the owner before a session's call of grant or revoke whatever `--yes` says, so
 * the owner runs them, from their own terminal or prompt; once the owner has enrolled a key, --yes also runs only in
 * the person's own run and takes that key's proof (T7418), as config set of an owner-gated key, since a script run
 * outside the host skips its ask. Without --yes each only shows the change; with it the old config is kept in the
 * backups folder and `serviceRoles` is rewritten, read again by the next call.
 */
/** The backup names of a config before `roles grant` or `roles revoke` changed it. */
export const GRANT_BACKUP_NAME = 'config.roles-grant';
export const REVOKE_BACKUP_NAME = 'config.roles-revoke';
/** The file with `serviceRoles` replaced, or gone once no role is left. */
function withRoles(file, roles) {
    const rest = Object.fromEntries(Object.entries(file).filter(([key]) => key !== 'serviceRoles'));
    return Object.keys(roles).length === 0 ? rest : { ...rest, serviceRoles: roles };
}
/** `--commands a,b`: names from the table, else a usage error naming them all. */
function commandsOf(text) {
    if (text === undefined) {
        return [];
    }
    return listOf('--commands', text).map((name) => {
        if (!isServiceCommand(name)) {
            throw new UsageError(`--commands: "${name}" is no command a service role may hold; one of: ${SERVICE_COMMANDS.join(', ')}`);
        }
        return name;
    });
}
function plannedRoles(file, runtime, name, change) {
    const current = checkedWholeConfig(file, runtime.userHome);
    const planned = change.plan(current.serviceRoles);
    if (!planned.ok) {
        throw new RefusedError(planned.problem);
    }
    const next = withRoles(file, planned.value);
    const role = planned.value[name];
    // A grant shows what its commands reach, pull requests included, so the owner says yes to that (T2984).
    const reach = change.verb === 'grant' && role !== undefined ? role.commands.map((command) => `REACH ${command}: ${SERVICE_COMMAND_REACH[command]}`) : [];
    return { next, nextConfig: checkedNextConfig(next, runtime.userHome), what: describeRole(name, role), reach };
}
/**
 * Only a revoke rewrites the auto mode lines: a stale grant there narrows nothing the hook allows, a stale revoke widens
 * it (T6672 F1). A grant's new line waits for the owner's own `automode install`, as `check` flags.
 */
function rewriteLines(runtime, kit, change, planned, write) {
    return change.verb === 'revoke' ? rewriteInstalledLines(runtime, kit, planned.nextConfig, write) : Promise.resolve(true);
}
/** Writes the planned roles, keeping the old config, and prints the result line and its reach. */
async function writeRoles(runtime, kit, writer, change, planned, signed) {
    const backup = await writer.write(planned.next, change.backupName);
    const by = signed ? ", signed by the owner's key" : '';
    runtime.out.stdout(`${change.verb === 'grant' ? 'GRANTED' : 'REVOKED'} ${planned.what}${by}; the old config is at ${backup}`);
    planned.reach.forEach((line) => runtime.out.stdout(line));
    const rewritten = await rewriteLines(runtime, kit, change, planned, true);
    if (!signed) {
        runtime.out.stdout(OFF_NOTE);
    }
    return rewritten ? EXIT.ok : EXIT.failed;
}
/** What a write prints while the owner proof is off, so the team knows only the host's ask held the permission change. */
export const OFF_NOTE = "NOTE no owner key is enrolled (owner.proof), so only the host's ask held this change; once the owner enrols one, roles grant --yes and roles revoke --yes take that key's proof in the owner's own run";
async function changeRoles(args, runtime, name, change) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'write');
    // A service role is a permission, an owner gate: once a key is enrolled, the host's ask alone no longer writes it.
    const proof = await teamProofState(runtime, kit.paths, config);
    const yes = args.switches.has('yes');
    if (proof.kind !== 'off') {
        const shown = await configFileJson(runtime, kit.load.path);
        const standing = checkedWholeConfig(shown, runtime.userHome);
        if (await unsignedStanding(runtime, kit, standing, change.standing(standing.serviceRoles))) {
            return signAsItStands(runtime, kit, standing, { proof, name, change }, { shown, yes });
        }
    }
    if (yes && proof.kind !== 'off') {
        return ownerChange(runtime, kit, config, { proof, name, change });
    }
    return configLockOf(runtime, kit, config).run(async (writer) => {
        const planned = plannedRoles(await configFileJson(runtime, kit.load.path), runtime, name, change);
        if (!yes) {
            const add = proof.kind === 'off' ? 'add --yes to write' : "add --yes: the owner's key signs it";
            runtime.out.stdout(`PREVIEW roles ${change.verb} ${planned.what}; nothing written (${add})`);
            planned.reach.forEach((line) => runtime.out.stdout(line));
            await rewriteLines(runtime, kit, change, planned, false);
            return EXIT.ok;
        }
        return writeRoles(runtime, kit, writer, change, planned, false);
    });
}
/**
 * With the owner proof on, as config set of an owner-gated key: --yes only in the person's own run, after the owner's
 * key signed the act. The gesture runs outside the config lock, as the owner may take long; the file is read again
 * under it, and roles changed meanwhile refuse the write, since the owner signed against the change they were shown.
 */
async function ownerChange(runtime, kit, config, run) {
    const { change, name } = run;
    refuseAgentRun(runtime, change);
    const shown = await configFileJson(runtime, kit.load.path);
    plannedRoles(shown, runtime, name, change);
    const at = runtime.clock.now();
    const outcome = await proveOwnerAct(runtime, kit.paths, config, run.proof, { team: kit.paths.team, act: change.act, commit: null, cardDigest: null });
    if (outcome.kind === 'refused') {
        throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the roles are unchanged`);
    }
    return configLockOf(runtime, kit, config).run(async (writer) => {
        const file = await configFileJson(runtime, kit.load.path);
        if (!isDeepStrictEqual(file['serviceRoles'], shown['serviceRoles'])) {
            throw new RefusedError(`the roles changed while the owner's key was asked; nothing written, run roles ${change.verb} again`);
        }
        // Planned again on the file under the lock, so a hire or retire written meanwhile is kept.
        const written = await writeRoles(runtime, kit, writer, change, plannedRoles(file, runtime, name, change), true);
        await recordOwnerAct(runtime, kit.paths, config, { at, act: change.act, outcome });
        return written;
    });
}
/** --yes of a roles change takes the owner's key, so only the person's own run may ask it. */
function refuseAgentRun(runtime, change) {
    const command = `${KIT_NAME} roles ${change.verb}`;
    refuseUnlessPerson(runtime, command, (mark) => `a service role is a permission, an owner gate, so ${command} --yes is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`);
}
/** Whether the owner gate check flags any of `targets`: a grant no signed act accounts for, or a revoke whose act the log lost. */
async function unsignedStanding(runtime, kit, config, targets) {
    if (targets === undefined) {
        return false;
    }
    // Roles only: the settings' rows are not read, so none of their warnings shows here.
    const unsigned = await teamUnsignedTargets(runtime, { paths: kit.paths, config }, async () => undefined);
    return targets.some((target) => unsigned.has(target));
}
/**
 * A grant the roles already hold, which no act the owner's key signed accounts for (one written before the key was
 * enrolled, or by hand), or a revoke already in effect whose signed act the log no longer holds, is signed as it stands
 * (T7521): the owner's way to clear its OWNER-GATE-UNPROVEN. Nothing is written to the config; the act is kept only
 * while the roles are still as they were read when the owner's key signed.
 */
async function signAsItStands(runtime, kit, config, run, read) {
    const { change, name } = run;
    const what = `roles ${change.verb} ${describeRole(name, config.serviceRoles[name])} as it stands`;
    if (!read.yes) {
        runtime.out.stdout(`PREVIEW sign ${what}, ${change.unsigned}; nothing written (add --yes: the owner's key signs it)`);
        return EXIT.ok;
    }
    refuseAgentRun(runtime, change);
    const at = runtime.clock.now();
    const outcome = await proveOwnerAct(runtime, kit.paths, config, run.proof, { team: kit.paths.team, act: change.act, commit: null, cardDigest: null });
    if (outcome.kind === 'refused') {
        throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the roles stay unsigned`);
    }
    return configLockOf(runtime, kit, config).run(async () => {
        const file = await configFileJson(runtime, kit.load.path);
        if (!isDeepStrictEqual(file['serviceRoles'], read.shown['serviceRoles'])) {
            throw new RefusedError(`the roles changed while the owner's key was asked; nothing kept, run roles ${change.verb} again`);
        }
        await recordOwnerAct(runtime, kit.paths, config, { at, act: change.act, outcome });
        runtime.out.stdout(`SIGNED ${what}, by the owner's key; the config is unchanged`);
        return EXIT.ok;
    });
}
/** `roles grant <role> --holder <id|name|team> [--commands <a,b>] [--yes]`. */
export async function grant(args, runtime) {
    const name = onePositional(args, 'role');
    const holderText = args.flags.get('holder');
    if (holderText === undefined) {
        throw new UsageError('roles grant needs --holder <id|name|team>: the session that will hold the role, or team for every session');
    }
    const commands = commandsOf(args.flags.get('commands'));
    let holder = { kind: 'team' };
    if (holderText !== 'team') {
        const kit = await openTeamKit(runtime);
        const roster = await rosterOf(runtime, kit, requireConfig(kit, runtime, 'write'));
        holder = { kind: 'session', id: sessionIdOf(roster, holderText) };
    }
    const act = rolesGrantAct(name, holder, commands);
    const holderWord = holder.kind === 'team' ? 'team' : holder.id;
    const standing = (roles) => heldSo(roles, name, holder, commands) ? [roleHolderTarget(name, holderWord), ...commands.map((command) => roleCommandTarget(name, command))] : undefined;
    return changeRoles(args, runtime, name, {
        verb: 'grant',
        backupName: GRANT_BACKUP_NAME,
        act,
        plan: (roles) => granted(roles, name, holder, commands),
        standing,
        unsigned: "which no act the owner's key signed granted",
    });
}
/** The words of `roles grant` the owner's key signs: the holder by session id, so a rename cannot shift it. */
export function rolesGrantAct(name, holder, commands) {
    return ['roles', 'grant', name, '--holder', holder.kind === 'team' ? 'team' : holder.id, ...(commands.length === 0 ? [] : ['--commands', commands.join(',')])];
}
/** The words of `roles revoke` the owner's key signs: the holder by session id, or none for the whole role. */
export function rolesRevokeAct(name, holder) {
    return ['roles', 'revoke', name, ...(holder === undefined ? [] : ['--holder', holder])];
}
/** `roles revoke <role> [--holder <id|name>] [--yes]`. */
export async function revoke(args, runtime) {
    const name = onePositional(args, 'role');
    const holderText = args.flags.get('holder');
    let holder;
    if (holderText !== undefined) {
        const kit = await openTeamKit(runtime);
        holder = sessionIdOf(await rosterOf(runtime, kit, requireConfig(kit, runtime, 'write')), holderText);
    }
    const act = rolesRevokeAct(name, holder);
    return changeRoles(args, runtime, name, {
        verb: 'revoke',
        backupName: REVOKE_BACKUP_NAME,
        act,
        plan: (roles) => revoked(roles, name, holder),
        standing: (roles) => (revokedSo(roles, name, holder) ? [roleTarget(name)] : undefined),
        unsigned: 'whose signed act the owner-act log no longer holds',
    });
}
/** `roles list`: each role, who holds it and what it runs. */
export async function list(args, runtime) {
    noPositionals(args);
    const kit = await openTeamKit(runtime);
    const roles = Object.entries(requireConfig(kit, runtime, 'read').serviceRoles);
    if (roles.length === 0) {
        runtime.out.stdout('no service roles; the owner grants one with `teamrig roles grant <role> --holder <id> --commands <a,b> --yes`');
        return EXIT.ok;
    }
    for (const [name, role] of roles) {
        runtime.out.stdout(describeRole(name, role));
    }
    return EXIT.ok;
}
