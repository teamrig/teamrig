import { isRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { envKey } from '../core/path-search.ts';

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
