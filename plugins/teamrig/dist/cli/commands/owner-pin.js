import { differing, named, shortSha, terminalHostsDir } from "../../composition/terminal-host-pins.js";
import { errorMessage, isRecord } from "../../core/guards.js";
import { KIT_NAME } from "../../core/home.js";
import { INTERFACE_MAJOR } from "../../interface/version.js";
import { onePositional, UsageError } from "../args.js";
import { checkedNextConfig, checkedWholeConfig, configFileJson, configLockOf, findTeam, openKit, requireConfig } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
import { refuseUnlessOwner } from "./owner.js";
/** The backup name of a config before `owner pin` changed a pin. */
export const PIN_BACKUP_NAME = 'config.owner-pin';
function entryOf(file, name) {
    const hosts = file['terminalHosts'];
    return isRecord(hosts) && Object.hasOwn(hosts, name) ? hosts[name] : undefined;
}
/** What a pin names, without its staged copy or the pin before. */
function plain(pin) {
    return 'path' in pin ? { path: pin.path, sha256: pin.sha256, args: pin.args } : { manifest: pin.manifest, sha256: pin.sha256, args: pin.args };
}
/** A version as a line names it: its version text and its manifest's hash, or a one-file host's hash. */
function shown(version) {
    const { pin } = version;
    return 'path' in pin ? `sha256 ${shortSha(pin.sha256)}` : `${version.version ?? 'version unknown'}  manifest ${shortSha(pin.sha256)}`;
}
function filesLine(before, after) {
    if (after.files === undefined) {
        return undefined;
    }
    if (before.files === undefined) {
        return `${after.files.size} listed; no copy of the pinned version is kept to compare`;
    }
    const paths = differing(before.files, after.files);
    const count = (is) => paths.filter((path) => is(before.files?.has(path) === true, after.files?.has(path) === true)).length;
    const counts = `${count((was, now) => was && now)} changed, ${count((was, now) => !was && now)} added, ${count((was, now) => was && !now)} removed`;
    return paths.length === 0 ? counts : `${counts} (${named(paths)})`;
}
/** The comparison every form shows, the same either way round. */
function compareLines(plan, serves) {
    const files = filesLine(plan.before, plan.after);
    const lines = [plan.name, `  pinned  ${shown(plan.before)}`, `  ${plan.move === 'new' ? 'new   ' : 'back  '}  ${shown(plan.after)}`];
    if (files !== undefined) {
        lines.push(`  files   ${files}`);
    }
    lines.push(plan.move === 'new' ? '  ran the new version once, for its capabilities' : '  ran the kept copy once, for its capabilities');
    if (serves.kind === 'failed') {
        lines.push(`  failed  ${serves.why}`);
        return lines;
    }
    const interfaces = serves.interfaces.length === 0 ? 'no interface' : `interface ${serves.interfaces.join(', ')}`;
    lines.push(`  speaks  ${interfaces}; ${KIT_NAME} needs ${INTERFACE_MAJOR}.x: ${serves.compatible ? 'compatible' : 'incompatible'}`);
    lines.push(`  serves  ${serves.requests.length === 0 ? 'nothing' : serves.requests.join(' ')}`);
    return lines;
}
async function planNew(runtime, dir, name, pin) {
    const found = await runtime.terminalHosts.found(plain(pin));
    if (found.kind === 'refused') {
        throw new RefusedError(`${name} cannot be pinned: ${found.why}`);
    }
    const after = found.version;
    if (after.pin.sha256 === pin.sha256 && pin.staged !== true) {
        throw new RefusedError(`${name} is pinned to its files as they are now (${shown(after)}); nothing to pin`);
    }
    // The same version again, from the host's own folder: the pin before it stays the one to go back to.
    const previous = after.pin.sha256 === pin.sha256 ? pin.previous : plain(pin);
    return { name, move: 'new', before: await runtime.terminalHosts.pinned(dir, plain(pin)), after, next: { ...after.pin, ...(previous === undefined ? {} : { previous }) } };
}
async function planBack(runtime, dir, name, pin) {
    const { previous } = pin;
    if (previous === undefined) {
        throw new RefusedError(`${name} has no pin before this one to go back to`);
    }
    const { terminalHosts } = runtime;
    return {
        name,
        move: 'back',
        before: await terminalHosts.pinned(dir, plain(pin)),
        after: await terminalHosts.pinned(dir, previous),
        next: { ...previous, staged: true, previous: plain(pin) },
    };
}
/** Why a version that answered so is not pinned, or undefined. */
function pinRefusal(plan, serves) {
    if (serves.kind === 'failed') {
        return `${plan.name} is not pinned: ${plan.move === 'new' ? 'the new version' : 'the kept copy'} did not answer for its capabilities`;
    }
    return serves.compatible ? undefined : `${plan.name} is not pinned: it speaks no interface of ${INTERFACE_MAJOR}.x`;
}
/** The pin as the config file holds it: no empty argument list. */
function pinJson(pin) {
    const { args, ...named } = plain(pin);
    return args.length === 0 ? named : { ...named, args: [...args] };
}
function entryJson(pin) {
    return { ...pinJson(pin), ...(pin.staged === true ? { staged: true } : {}), ...(pin.previous === undefined ? {} : { previous: pinJson(pin.previous) }) };
}
/** Every sha256 the pins name, now and before: the copies a team keeps. */
function keptShas(pins) {
    return new Set(Object.values(pins).flatMap((pin) => [pin.sha256, ...(pin.previous === undefined ? [] : [pin.previous.sha256])]));
}
/** Writes the planned pin, if the entry is still the one the plan was made on; the backup's path. */
async function writePin(runtime, kit, dir, plan, seen) {
    return configLockOf(runtime, kit, requireConfig(kit, runtime, 'write')).run(async (writer) => {
        const file = await configFileJson(runtime, kit.load.path);
        if (JSON.stringify(entryOf(file, plan.name)) !== JSON.stringify(seen)) {
            throw new RefusedError(`terminalHosts.${plan.name} changed while this ran; run it again`);
        }
        const hosts = isRecord(file['terminalHosts']) ? file['terminalHosts'] : {};
        const next = { ...file, terminalHosts: { ...hosts, [plan.name]: entryJson(plan.next) } };
        const { terminalHosts } = checkedNextConfig(next, runtime.userHome);
        const backup = await writer.write(next, PIN_BACKUP_NAME);
        try {
            await runtime.terminalHosts.prune(dir, keptShas(terminalHosts));
        }
        catch (error) {
            runtime.out.stderr(`WARN the copies no pin names were not all removed from ${dir}: ${errorMessage(error)}`);
        }
        return backup;
    });
}
/**
 * `owner pin <host> [--preview] [--rollback]` (#2282): the owner pins an outside terminal host to its files as they are
 * now, or with `--rollback` back to the pin before. Both show the pinned and the other version, run that one once for
 * its capabilities on the rules of a pinned run, and refuse one that does not answer or speaks no interface of
 * teamrig's major; with `--preview` nothing is pinned. A pin replaced is kept as `previous`, its copy in the team's
 * folder, so going back needs no file of the host's; copies no pin names are removed. Every form is the owner's alone
 * (`refuseUnlessOwner`), the preview too, as it runs code the owner has not pinned.
 */
export async function ownerPin(args, runtime) {
    refuseUnlessOwner(runtime, 'pin');
    const name = onePositional(args, 'host');
    const back = args.switches.has('rollback');
    const preview = args.switches.has('preview');
    const { team } = await findTeam(runtime);
    const kit = await openKit(runtime, team);
    const file = await configFileJson(runtime, kit.load.path);
    const pins = checkedWholeConfig(file, runtime.userHome).terminalHosts;
    const pin = Object.hasOwn(pins, name) ? pins[name] : undefined;
    if (pin === undefined) {
        const known = Object.keys(pins);
        throw new UsageError(`"${name}" is no host in terminalHosts; ${known.length === 0 ? 'the team pins none' : `one of: ${known.join(', ')}`}`);
    }
    const dir = terminalHostsDir(kit.paths.kitHome, team);
    const plan = await (back ? planBack : planNew)(runtime, dir, name, pin);
    const serves = await runtime.terminalHosts.serves(dir, plan.next);
    compareLines(plan, serves).forEach((line) => runtime.out.stdout(line));
    const refusal = pinRefusal(plan, serves);
    if (refusal !== undefined) {
        throw new RefusedError(refusal);
    }
    const target = plan.after.version ?? shown(plan.after);
    if (preview) {
        runtime.out.stdout(`PREVIEW nothing pinned; run \`${KIT_NAME} owner pin ${name}${back ? ' --rollback' : ''}\` to ${back ? 'go back to' : 'pin'} ${target}.`);
        return EXIT.ok;
    }
    const backup = await writePin(runtime, kit, dir, plan, entryOf(file, name));
    runtime.out.stdout(`PINNED ${name} ${target}${back ? ', the pin before' : ''}; the old config is at ${backup}`);
    return EXIT.ok;
}
