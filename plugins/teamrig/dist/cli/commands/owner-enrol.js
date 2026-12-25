import { settingAt, withSetting } from "../../config/setting-edit.js";
import { KIT_NAME } from "../../core/home.js";
import { enrolmentOnRecord } from "../../owner-proof/enrolment.js";
import { isOwnerProofAdapterId, OWNER_PROOF_ADAPTERS } from "../../owner-proof/port.js";
import { refuseUnlessPerson } from "../agent-run.js";
import { noPositionals, requiredFlag, UsageError } from "../args.js";
import { checkedNextConfig, configFileJson, configLockOf, openTeamKit, requireConfig, rewritableConfig } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
/** The key name `owner enrol` makes when `--key` names none. */
export const DEFAULT_OWNER_KEY = `${KIT_NAME}-owner`;
/** The backup name of the config `owner enrol --yes` replaces. */
export const ENROL_BACKUP_NAME = 'owner.enrol';
/** A key name an adapter passes to its system's key store: plain characters only, so no store reads it as anything else. */
const KEY_NAME = /^[A-Za-z0-9._-]{1,64}$/;
/** The most characters KEY_NAME takes. */
const KEY_NAME_MAX = 64;
/** The adapters that make a key: every one but `none`. */
const KEYED_ADAPTERS = OWNER_PROOF_ADAPTERS.filter((id) => id !== 'none').join(', ');
/** `--adapter <id>`: an adapter that makes a key. */
function adapterOf(text) {
    if (!isOwnerProofAdapterId(text) || text === 'none') {
        throw new UsageError(`--adapter takes the adapter that makes the owner's key, one of ${KEYED_ADAPTERS}, not "${text}"`);
    }
    return text;
}
/** `--key <name>`, or DEFAULT_OWNER_KEY. */
function keyIdOf(text) {
    const keyId = text ?? DEFAULT_OWNER_KEY;
    if (!KEY_NAME.test(keyId)) {
        throw new UsageError(`--key takes 1 to 64 letters, digits, dots, dashes or underscores, not "${keyId}"`);
    }
    return keyId;
}
/**
 * Refuses an enrol over a key already pinned: a new key would replace the one every proof is checked against, which
 * only the old key may sign over, and that is not built yet.
 */
function refuseIfPinned(pins) {
    const why = pinnedWhy(pins);
    if (why !== undefined) {
        throw new RefusedError(why);
    }
}
function pinnedWhy(pins) {
    return pins.length > 0
        ? `owner.proof.pins holds a key already; ${KIT_NAME} owner enrol makes the first key only, and replacing a pinned key is not supported yet`
        : undefined;
}
/**
 * Refuses an enrol once a key was ever enrolled, even with the pins emptied since: the proof is then turned down
 * (security T5908 G1), and a fresh key in its place would be a rotation the old key never signed (T4758 C4).
 */
async function refuseIfEnrolled(runtime, path) {
    const why = await enrolledWhy(runtime, path);
    if (why !== undefined) {
        throw new RefusedError(why);
    }
}
async function enrolledWhy(runtime, path) {
    return (await enrolmentOnRecord(runtime.files, path))
        ? `an owner key was enrolled for this team before, so the owner proof is turned down, not unset; ${KIT_NAME} owner enrol makes the first key only, and replacing an enrolled key is not supported yet`
        : undefined;
}
/** The pins the file as written holds, or none when it names no list. */
function pinsInFile(file) {
    const pins = settingAt(file, 'owner.proof.pins');
    return Array.isArray(pins) ? pins : [];
}
/** The line that makes the owner's key, as the person types it; it names the key when it is not the default one. */
export function enrolCommand(adapterId, keyId = DEFAULT_OWNER_KEY) {
    const named = keyId === DEFAULT_OWNER_KEY ? '' : ` --key ${keyId}`;
    return `${KIT_NAME} owner enrol --adapter ${adapterId}${named} --yes`;
}
/** A key name that ends in a count of up to 4 digits; a longer run of digits, such as a date, is part of the name. */
const COUNTED_KEY = /^(.+)-(\d{1,4})$/;
/** Another name for a key whose name is taken: `teamrig-owner` gives `teamrig-owner-2`, and that `teamrig-owner-3`. */
export function nextKeyId(keyId) {
    const [, stem = keyId, count = '1'] = COUNTED_KEY.exec(keyId) ?? [];
    const end = `-${Number(count) + 1}`;
    return `${stem.slice(0, KEY_NAME_MAX - end.length)}${end}`;
}
/**
 * What the person does after no key named `keyId` was made: the fix where one is known, the line to run again, which
 * names another key when that name is taken, and the skip.
 */
function afterNoKey(adapterId, keyId, { fix, keyTaken }) {
    const again = `${enrolCommand(adapterId, keyTaken === true ? nextKeyId(keyId) : keyId)} in your own terminal`;
    const mend = fix === undefined ? `no fix is known; to try again later, run ${again}` : `fix: ${fix}, then run ${again}`;
    return `${mend}; or skip it: ${KIT_NAME} works without an owner key`;
}
/** The line `owner enrol --yes` prints once the key is pinned. */
export function enrolledLine(key, adapter, backup) {
    return `ENROLLED ${key.keyId} (${key.algorithm}) with ${adapter}: owner.proof.adapter and owner.proof.pins are set; the old config is at ${backup}`;
}
/** The line `owner enrol` prints without --yes. */
export function enrolPreviewLine(keyId, adapter) {
    return `PREVIEW owner enrol: ${adapter} makes the key ${keyId} after the owner's gesture, and it is pinned as owner.proof.pins with owner.proof.adapter ${adapter}; nothing asked or written (add --yes)`;
}
/**
 * `owner enrol --adapter <id> [--key <name>] [--yes]`: the owner's one gesture makes the key that signs their acts
 * (T4758 C9), and its public key is pinned in the team config with the adapter that holds it. Without --yes it shows
 * what it would do, asking no gesture. Refused with --yes in any run but the person's own (refuseUnlessPerson), on a
 * config that cannot be rewritten (rewritableConfig), when a key is pinned already or was ever enrolled, when the adapter cannot make a key
 * on this system, and when the owner declines the gesture. The gesture runs outside the config lock, as the owner may
 * take long; the file is read again under it, so a key pinned meanwhile refuses this one.
 */
export async function ownerEnrol(args, runtime) {
    const yes = args.switches.has('yes');
    if (yes) {
        refuseUnlessPerson(runtime, `${KIT_NAME} owner enrol`, (mark) => `${KIT_NAME} owner enrol makes the owner's key, so it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`);
    }
    noPositionals(args);
    const adapterId = adapterOf(requiredFlag(args.flags, 'adapter'));
    const keyId = keyIdOf(args.flags.get('key'));
    const look = await readyEnrolment(runtime, adapterId, keyId);
    if (look.kind !== 'ready') {
        throw new RefusedError(look.why);
    }
    const { ready } = look;
    if (!yes) {
        runtime.out.stdout(enrolPreviewLine(keyId, adapterId));
        return EXIT.ok;
    }
    const made = await makeOwnerKey(ready, keyId);
    if (made.kind === 'not-made') {
        throw new RefusedError(made.why);
    }
    return pinOwnerKey(runtime, ready, made.key);
}
/**
 * The run's team, read for an enrol: refused on a config that cannot be rewritten; held or unavailable as
 * {@link EnrolmentLook} says. Nothing is asked or written.
 */
export async function readyEnrolment(runtime, adapterId, keyId) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const load = rewritableConfig(kit);
    const held = pinnedWhy(config.owner.proof.pins) ?? (await enrolledWhy(runtime, kit.paths.ownerProofEnrolment));
    if (held !== undefined) {
        return { kind: 'held', why: held };
    }
    const adapter = runtime.ownerProof(adapterId);
    const readiness = await adapter.readiness();
    if (readiness.kind === 'unavailable') {
        return { kind: 'unavailable', why: `${adapterId} cannot make a key on this system: ${readiness.why}; ${afterNoKey(adapterId, keyId, readiness)}` };
    }
    return { kind: 'ready', ready: { kit, config, load, adapterId, adapter } };
}
/**
 * Asks the owner's gesture, which makes the key; nothing is written. `owner enrol --yes` and `teamrig install`'s
 * inputs step share it, and each says a key not made in its own way. The caller has made sure a person runs it.
 */
export async function makeOwnerKey(ready, keyId) {
    const { adapterId, adapter } = ready;
    const outcome = await adapter.enrol(keyId);
    switch (outcome.kind) {
        case 'enrolled':
            return { kind: 'made', key: outcome.key };
        case 'declined':
            return {
                kind: 'not-made',
                why: `the owner declined ${adapterId}'s prompt, so no key was made and nothing was written; to enrol it later, run ${enrolCommand(adapterId, keyId)} in your own terminal; or skip it: ${KIT_NAME} works without an owner key`,
            };
        case 'unavailable':
            return { kind: 'not-made', why: `${adapterId} made no key: ${outcome.why}; nothing was written; ${afterNoKey(adapterId, keyId, outcome)}` };
    }
}
/** Pins a key the owner's gesture made, under the config lock. */
export async function pinOwnerKey(runtime, ready, key) {
    const { kit, config, load, adapterId } = ready;
    return configLockOf(runtime, kit, config).run(async (writer) => {
        // Read under the lock, so a change written meanwhile is kept, and a key pinned meanwhile refuses this one.
        const file = await configFileJson(runtime, load.path);
        refuseIfPinned(pinsInFile(file));
        await refuseIfEnrolled(runtime, kit.paths.ownerProofEnrolment);
        const pinned = { keyId: key.keyId, algorithm: key.algorithm, publicKeyPem: key.publicKeyPem };
        const next = withSetting(withSetting(file, 'owner.proof.adapter', adapterId), 'owner.proof.pins', [pinned]);
        checkedNextConfig(next, runtime.userHome);
        const backup = await writer.write(next, ENROL_BACKUP_NAME);
        runtime.out.stdout(enrolledLine(key, adapterId, backup));
        return EXIT.ok;
    });
}
