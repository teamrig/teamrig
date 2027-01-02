import { isRecord } from '../core/guards.ts';
import { parseHookEnvList, type HookEnvList } from './hook-env.ts';

/**
 * The rules this version's served runs keep, as one number (T8481, C2): a run does nothing that may happen only once,
 * and writes no state once its client left. Raise it with any change to what a client may count on, so a client and a
 * service that differ on it never share a run.
 */
export const HOOK_CONTRACT = 1;

/**
 * What `<kit home>/serve-hook.key` holds (T7567, M1; T7731, C1): the start's hook key and the variable allowlist its
 * hook route applies, written together in one user-only file so a client never pairs one start's key with another's
 * list. The client signs with the key and sends only the variables the list lets through. The text also names the
 * {@link HOOK_CONTRACT} its service keeps.
 */
export interface HookKeyFile {
  readonly key: string;
  readonly env: HookEnvList;
}

/** The file's text: one JSON line. */
export function hookKeyFileText(file: HookKeyFile): string {
  return `${JSON.stringify({ contract: HOOK_CONTRACT, key: file.key, env: { names: file.env.names, prefix: file.env.prefix, foldCase: file.env.foldCase } })}\n`;
}

/**
 * The file the text holds; undefined for a torn or hand-edited file, or one of a start that names no contract or
 * another one, so the client runs the hook in its own process and sends nothing.
 */
export function parseHookKeyFile(text: string): HookKeyFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { contract, key, env: envValue } = value;
  const env = parseHookEnvList(envValue);
  if (contract !== HOOK_CONTRACT || typeof key !== 'string' || key === '' || env === undefined) {
    return undefined;
  }
  return { key, env };
}
