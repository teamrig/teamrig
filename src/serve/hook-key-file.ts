import { isRecord } from '../core/guards.ts';
import { parseHookEnvList, type HookEnvList } from './hook-env.ts';

/**
 * What `<kit home>/serve-hook.key` holds (T7567, M1; T7731, C1): the start's hook key and the variable allowlist its
 * hook route applies, written together in one user-only file so a client never pairs one start's key with another's
 * list. The client signs with the key and sends only the variables the list lets through.
 */
export interface HookKeyFile {
  readonly key: string;
  readonly env: HookEnvList;
}

/** The file's text: one JSON line. */
export function hookKeyFileText(file: HookKeyFile): string {
  return `${JSON.stringify({ key: file.key, env: { names: file.env.names, prefix: file.env.prefix, foldCase: file.env.foldCase } })}\n`;
}

/**
 * The file the text holds; undefined for a torn or hand-edited file, or one an older start wrote with the key alone,
 * so the client runs the hook in its own process and sends nothing.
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
  const { key, env: envValue } = value;
  const env = parseHookEnvList(envValue);
  if (typeof key !== 'string' || key === '' || env === undefined) {
    return undefined;
  }
  return { key, env };
}
