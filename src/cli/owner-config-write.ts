import { isDeepStrictEqual } from 'node:util';
import { settingAt, withSetting } from '../config/setting-edit.ts';
import type { KitConfig } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { refuseUnlessPerson } from './agent-run.ts';
import { checkedNextConfig, configFileJson, configLockOf, type Kit } from './kit.ts';
import { proveOwnerAct, proveRefusalText, recordOwnerAct, type RanOwnerAct } from './owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from './runtime.ts';

/** How a command words its write of an owner-gated key. */
export interface OwnerWriteWords {
  /** The command without `teamrig`, `config set`: what a refusal tells the owner to run again. */
  readonly command: string;
  /** What the preview says it would do, `set`; its result line opens with it in capitals. */
  readonly verb: string;
  /** The whole line the owner types in their own terminal. */
  readonly line: string;
  /** A value of the key as the lines show it; undefined for a key not in the file. */
  readonly shown: (value: unknown) => string;
}

/** One key of the team config the owner writes, and what their key signs for it. */
export interface OwnerWrite {
  readonly kit: Kit;
  readonly config: KitConfig;
  /** The team config's file. */
  readonly path: string;
  readonly key: string;
  /** The key's new value; undefined removes it. */
  readonly value: unknown;
  /** The words of the command the owner's key signs. */
  readonly act: readonly string[];
  readonly proof: ProofState;
  /** Whether no act the owner's key signed accounts for the key as the config holds it; asked only when it holds `value` already. */
  readonly unsigned: () => Promise<boolean>;
  /** Why the config as the file holds it cannot take this change, such as another key that still needs this one; undefined when it can. */
  readonly blocked?: (file: JsonRecord) => string | undefined;
  readonly yes: boolean;
  readonly backupName: string;
  readonly words: OwnerWriteWords;
}

/**
 * Writes an owner-gated key of the team config (T5900 S4): without --yes a preview, in any run; with --yes only in the
 * person's own run, after their key signed the act, so a team with no key enrolled is refused. The gesture runs outside
 * the config lock, as the owner may take long; the file is read again under it, and a value changed meanwhile refuses
 * the write, since the owner signed against the value they were shown: the run says the change itself before the key's
 * prompt, as an earlier preview may be old (T7386 C1). A value the key already holds is signed as it
 * stands when no act the owner's key signed accounts for it (T7521), such as one set before the key was enrolled: the
 * owner's way to clear its OWNER-GATE-UNPROVEN; else it is unchanged and asks no gesture.
 */
export async function writeAsOwner(runtime: CliRuntime, write: OwnerWrite): Promise<ExitCode> {
  const { kit, config, path, key, value, words } = write;
  if (write.yes) {
    refuseUnlessPerson(
      runtime,
      `${KIT_NAME} ${words.command} ${key}`,
      (mark) =>
        `${key} is an owner gate, so ${KIT_NAME} ${words.command} of it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); ` +
        `the owner types it in their own terminal: ${words.line}`,
    );
  }
  const shown = await configFileJson(runtime, path);
  const old = settingAt(shown, key);
  if (isDeepStrictEqual(old, value)) {
    if (await write.unsigned()) return signAsItStands(runtime, write, old);
    runtime.out.stdout(`UNCHANGED ${key} ${words.shown(old)}`);
    return EXIT.ok;
  }
  refuseWhenBlocked(write, shown);
  checkedNextConfig(withSetting(shown, key, value), runtime.userHome);
  const what = `${key} ${words.shown(old)} -> ${words.shown(value)}`;
  if (!write.yes) {
    runtime.out.stdout(`PREVIEW ${words.verb} ${what}; nothing written (add --yes: the owner's key signs it)`);
    return EXIT.ok;
  }
  const ran = await signedAct(runtime, write, { doing: `${words.verb} ${what}`, left: `${key} is unchanged` });
  return configLockOf(runtime, kit, config).run(async (writer) => {
    const file = await configFileJson(runtime, path);
    const now = settingAt(file, key);
    if (!isDeepStrictEqual(now, old)) {
      throw new RefusedError(`${key} changed while the owner's key was asked (now ${words.shown(now)}); nothing written, run ${words.command} again`);
    }
    // Asked again: another key may have come to need this one while the owner's key was asked, which leaves this key as shown.
    refuseWhenBlocked(write, file);
    const next = withSetting(file, key, value);
    checkedNextConfig(next, runtime.userHome);
    const backup = await writer.write(next, write.backupName);
    await recordOwnerAct(runtime, kit.paths, config, ran);
    runtime.out.stdout(`${words.verb.toUpperCase()} ${what}, signed by the owner's key; the old config is at ${backup}`);
    return EXIT.ok;
  });
}

/** Refuses the change while the caller's check finds the config cannot take it, before a preview, a gesture or a write. */
function refuseWhenBlocked(write: OwnerWrite, file: JsonRecord): void {
  const why = write.blocked?.(file);
  if (why !== undefined) {
    throw new RefusedError(`${why}; ${write.key} is unchanged`);
  }
}

/**
 * Signs the value the key holds as it stands and keeps the act, writing nothing to the config: the act accounts for
 * the value from now on. The value is read again under the lock after the gesture, as for a change.
 */
async function signAsItStands(runtime: CliRuntime, write: OwnerWrite, old: unknown): Promise<ExitCode> {
  const { kit, config, path, key, words } = write;
  const what = `${key} ${words.shown(old)} as it stands, which no act the owner's key signed set`;
  if (!write.yes) {
    runtime.out.stdout(`PREVIEW sign ${what}; nothing written (add --yes: the owner's key signs it)`);
    return EXIT.ok;
  }
  const ran = await signedAct(runtime, write, { doing: `sign ${what}`, left: `${key} stays unsigned` });
  return configLockOf(runtime, kit, config).run(async () => {
    const now = settingAt(await configFileJson(runtime, path), key);
    if (!isDeepStrictEqual(now, old)) {
      throw new RefusedError(`${key} changed while the owner's key was asked (now ${words.shown(now)}); nothing kept, run ${words.command} again`);
    }
    await recordOwnerAct(runtime, kit.paths, config, ran);
    runtime.out.stdout(`SIGNED ${key} ${words.shown(old)} as it stands, by the owner's key; the config is unchanged`);
    return EXIT.ok;
  });
}

/** What the owner reads of an act besides its signed words. */
interface ActWords {
  /** What the run is about to do, said before the key's prompt. */
  readonly doing: string;
  /** How the key stands when nothing was signed, which ends the refusal. */
  readonly left: string;
}

/**
 * Asks the owner's key to sign the act, after saying on stderr what the run is about to do; refused when it did not
 * sign, or when no key is enrolled. A proof that cannot ask is refused with nothing announced.
 */
async function signedAct(runtime: CliRuntime, write: OwnerWrite, { doing, left }: ActWords): Promise<RanOwnerAct> {
  const { kit, config, act, words } = write;
  if (write.proof.kind === 'on') runtime.out.stderr(`about to ${doing}`);
  const at = runtime.clock.now();
  const outcome = await proveOwnerAct(runtime, kit.paths, config, write.proof, { team: kit.paths.team, act, commit: null, cardDigest: null });
  if (outcome.kind !== 'proved') {
    const why = outcome.kind === 'refused' ? proveRefusalText(outcome.refusal) : `no owner key is enrolled, so nothing can sign ${KIT_NAME} ${words.command}`;
    throw new RefusedError(`${why}; ${left}`);
  }
  return { at, act, outcome };
}
