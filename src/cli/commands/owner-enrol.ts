import { settingAt, withSetting } from '../../config/setting-edit.ts';
import type { KitConfig } from '../../config/types.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { enrolmentOnRecord } from '../../owner-proof/enrolment.ts';
import type { PinnedKey } from '../../owner-proof/pin.ts';
import { isOwnerProofAdapterId, OWNER_PROOF_ADAPTERS, type OwnerProofAdapter, type OwnerProofAdapterId } from '../../owner-proof/port.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { noPositionals, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { checkedNextConfig, configFileJson, configLockOf, openTeamKit, requireConfig, rewritableConfig, type Kit, type LoadedConfig } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

/** The key name `owner enrol` makes when `--key` names none. */
export const DEFAULT_OWNER_KEY = `${KIT_NAME}-owner`;

/** The backup name of the config `owner enrol --yes` replaces. */
export const ENROL_BACKUP_NAME = 'owner.enrol';

/** A key name an adapter passes to its system's key store: plain characters only, so no store reads it as anything else. */
const KEY_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** The adapters that make a key: every one but `none`. */
const KEYED_ADAPTERS = OWNER_PROOF_ADAPTERS.filter((id) => id !== 'none').join(', ');

/** `--adapter <id>`: an adapter that makes a key. */
function adapterOf(text: string): OwnerProofAdapterId {
  if (!isOwnerProofAdapterId(text) || text === 'none') {
    throw new UsageError(`--adapter takes the adapter that makes the owner's key, one of ${KEYED_ADAPTERS}, not "${text}"`);
  }
  return text;
}

/** `--key <name>`, or DEFAULT_OWNER_KEY. */
function keyIdOf(text: string | undefined): string {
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
function refuseIfPinned(pins: readonly unknown[]): void {
  if (pins.length > 0) {
    throw new RefusedError(`owner.proof.pins holds a key already; ${KIT_NAME} owner enrol makes the first key only, and replacing a pinned key is not supported yet`);
  }
}

/**
 * Refuses an enrol once a key was ever enrolled, even with the pins emptied since: the proof is then turned down
 * (security T5908 G1), and a fresh key in its place would be a rotation the old key never signed (T4758 C4).
 */
async function refuseIfEnrolled(runtime: Pick<CliRuntime, 'files'>, path: string): Promise<void> {
  if (await enrolmentOnRecord(runtime.files, path)) {
    throw new RefusedError(`an owner key was enrolled for this team before, so the owner proof is turned down, not unset; ${KIT_NAME} owner enrol makes the first key only, and replacing an enrolled key is not supported yet`);
  }
}

/** The pins the file as written holds, or none when it names no list. */
function pinsInFile(file: JsonRecord): readonly unknown[] {
  const pins = settingAt(file, 'owner.proof.pins');
  return Array.isArray(pins) ? pins : [];
}

/** The line `owner enrol --yes` prints once the key is pinned. */
export function enrolledLine(key: PinnedKey, adapter: OwnerProofAdapterId, backup: string): string {
  return `ENROLLED ${key.keyId} (${key.algorithm}) with ${adapter}: owner.proof.adapter and owner.proof.pins are set; the old config is at ${backup}`;
}

/** The line `owner enrol` prints without --yes. */
export function enrolPreviewLine(keyId: string, adapter: OwnerProofAdapterId): string {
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
export async function ownerEnrol(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const yes = args.switches.has('yes');
  if (yes) {
    refuseUnlessPerson(
      runtime,
      `${KIT_NAME} owner enrol`,
      (mark) => `${KIT_NAME} owner enrol makes the owner's key, so it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`,
    );
  }
  noPositionals(args);
  const adapterId = adapterOf(requiredFlag(args.flags, 'adapter'));
  const keyId = keyIdOf(args.flags.get('key'));
  const ready = await readyEnrolment(runtime, adapterId);
  if (!yes) {
    runtime.out.stdout(enrolPreviewLine(keyId, adapterId));
    return EXIT.ok;
  }
  return enrolOwner(runtime, ready, keyId);
}

/** A team an owner key may be enrolled for, as {@link readyEnrolment} found it. */
export interface ReadyEnrolment {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly load: LoadedConfig;
  readonly adapterId: OwnerProofAdapterId;
  readonly adapter: OwnerProofAdapter;
}

/**
 * The run's team, read for an enrol: refused on a config that cannot be rewritten, when a key is pinned already or was
 * ever enrolled, and when the adapter cannot make a key on this system. Nothing is asked or written.
 */
export async function readyEnrolment(runtime: CliRuntime, adapterId: OwnerProofAdapterId): Promise<ReadyEnrolment> {
  const kit = await openTeamKit(runtime);
  const config: KitConfig = requireConfig(kit, runtime, 'read');
  const load = rewritableConfig(kit);
  refuseIfPinned(config.owner.proof.pins);
  await refuseIfEnrolled(runtime, kit.paths.ownerProofEnrolment);
  const adapter = runtime.ownerProof(adapterId);
  if (!(await adapter.available())) {
    throw new RefusedError(`the ${adapterId} owner proof adapter cannot make a key on this system`);
  }
  return { kit, config, load, adapterId, adapter };
}

/**
 * The owner's gesture makes the key, then it is pinned under the config lock: `owner enrol --yes`'s write, which
 * `teamrig install`'s inputs step reuses once the person said yes. The caller has made sure a person runs it.
 */
export async function enrolOwner(runtime: CliRuntime, ready: ReadyEnrolment, keyId: string): Promise<ExitCode> {
  const { kit, config, load, adapterId, adapter } = ready;
  const outcome = await adapter.enrol(keyId);
  if (outcome.kind === 'declined') {
    throw new RefusedError(`the owner declined ${adapterId}'s prompt, so no key was made and nothing was written`);
  }
  if (outcome.kind === 'unavailable') {
    throw new RefusedError(`${adapterId} made no key: ${outcome.why}; nothing was written`);
  }
  const { key } = outcome;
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
