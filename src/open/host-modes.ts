import { isRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { envKey } from '../core/path-search.ts';
import type { ModesOnResume, StartKind } from '../ports/host/index.ts';

/**
 * The mode variables a host session ran with (the host port's `childEnv.modes`), each set one by name and value. A
 * host session started in such a mode resumes only in it (Claude Code's Code Mode, T6048), so the hooks record them and
 * a resume of that host session sets them again, whatever the environment of the command that resumes it.
 */
export type HostModes = Readonly<Record<string, string>>;

/** The variables `names` declares that `env` sets to a non-blank value: what a host session runs with. */
export function modesOf(env: Env, names: readonly string[], platform: NodeJS.Platform): HostModes {
  return Object.fromEntries(
    names.flatMap((name) => {
      const key = envKey(env, name, platform);
      const value = key === undefined ? undefined : env[key];
      return value === undefined || value.trim() === '' ? [] : [[name, value]];
    }),
  );
}

/**
 * `env` for a resume of a host session that ran with `recorded`: each variable `names` declares is set as recorded,
 * and one it ran without is left out, in any case, as Windows reads names. Unrecorded (a record written before modes
 * were kept, or none), `env` stays as it is.
 */
export function withModes(env: Env, names: readonly string[], recorded: HostModes | undefined): Env {
  if (recorded === undefined || names.length === 0) {
    return env;
  }
  const declared = new Set(names.map((name) => name.toUpperCase()));
  const kept = Object.entries(env).filter(([name]) => !declared.has(name.toUpperCase()));
  const set = Object.entries(recorded).filter(([name]) => declared.has(name.toUpperCase()));
  return Object.fromEntries([...kept, ...set]);
}

/** The starts that begin a host session in this process's environment; any other carries on one begun elsewhere. */
const OWN_START_KINDS: ReadonlySet<StartKind | undefined> = new Set<StartKind | undefined>(['new', 'cleared', undefined]);

/** The modes a start records for its host session, and the ones its environment sets that the session does not run in. */
export interface StartModes {
  /** Undefined: none known (a host that declares none, or a resume of a host session no record holds). */
  readonly modes: HostModes | undefined;
  /** The environment's modes when they differ from `modes`, set to at least one variable; else undefined. */
  readonly unapplied: HostModes | undefined;
}

/**
 * The modes host session start `kind` runs with, as its hook reads `told` in its environment and the session's record
 * kept `kept` for the same host session. On a host whose sessions keep the modes they began with through a compaction
 * and a resume (`onResume` `kept`, the host port's `childEnv.modesOnResume`, T6500), those are kept as recorded,
 * whatever the resuming command's environment; a resume or fork of one no record holds is unknown, never guessed from
 * the environment. A new host session, a /clear, a host that names no start kind and every start on a host whose
 * resumes take the environment's modes run with `told`.
 */
export function startModesOf(told: HostModes | undefined, onResume: ModesOnResume, kind: StartKind | undefined, kept: HostModes | undefined): StartModes {
  if (told === undefined) {
    return { modes: undefined, unapplied: undefined };
  }
  if (onResume === 'environment') {
    return { modes: told, unapplied: undefined };
  }
  const modes = kept ?? (OWN_START_KINDS.has(kind) ? told : undefined);
  const unapplied = Object.keys(told).length > 0 && (modes === undefined || !sameModes(modes, told)) ? told : undefined;
  return { modes, unapplied };
}

/** Whether `a` and `b` set the same variables to the same values. */
export function sameModes(a: HostModes, b: HostModes): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => b[name] === a[name]);
}

/** `modes` as words: `NAME=value` each, or that it sets none. */
export function modesText(modes: HostModes): string {
  const set = Object.entries(modes).map(([name, value]) => `${name}=${value}`);
  return set.length === 0 ? 'no mode variable' : set.join(', ');
}

/**
 * A record's `modes` field; undefined when it is missing or damaged, so a damaged one costs only the modes, never the
 * record that holds it.
 */
export function hostModesField(value: unknown): HostModes | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  const set = entries.flatMap(([name, text]) => (typeof text === 'string' ? [[name, text] as const] : []));
  return set.length === entries.length ? Object.fromEntries(set) : undefined;
}
