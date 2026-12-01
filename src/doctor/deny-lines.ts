import type { Files } from '../core/files.ts';
import type { HostDenyRules, HostRulesPlace } from '../ports/host/permissions.ts';

/**
 * The deny lines that keep a session's tools off the well-known credential homes come from the host
 * (`HostPermissions.denyLines`). A deny line beats any hook's allow and the AI CLI's automatic approval, so it holds
 * where a read-only allow hook would approve `cat` of a secret file. teamrig never writes permissions: doctor and
 * `check` print the missing ones for the user to add, where and how the host's `denyRules` say.
 */

/**
 * A file a session reads deny rules from, as `readDenyRules` finds it: `deny` holds its deny rules (empty when it has
 * none), `unreadable` is a file the AI CLI could not read either, with the host's problem, never its text.
 */
export type SettingsDeny =
  | { readonly kind: 'deny'; readonly path: string; readonly deny: readonly string[] }
  | { readonly kind: 'unreadable'; readonly path: string; readonly problem: string };

async function readOne(rules: HostDenyRules, files: Files, path: string): Promise<SettingsDeny | undefined> {
  const text = await files.read(path);
  if (text === undefined) {
    return undefined;
  }
  const read = rules.read(text);
  return read.ok ? { kind: 'deny', path, deny: read.value } : { kind: 'unreadable', path, problem: read.problem };
}

/** The files of one place: the file itself, or each file of the folder the host loads, by name order. */
async function pathsOf(place: HostRulesPlace, files: Files): Promise<string[]> {
  if (place.kind === 'file') {
    return [place.path];
  }
  const names = [...(await files.list(place.folder))].sort();
  return names.flatMap((name) => {
    const path = place.pathOf(name);
    return path === undefined ? [] : [path];
  });
}

/**
 * The deny rules of each file a session started in `project` reads, in the order the host's places give. A missing
 * file or folder is left out; it only reads.
 */
export async function readDenyRules(rules: HostDenyRules, files: Files, userHome: string, project: string): Promise<SettingsDeny[]> {
  const paths = (await Promise.all(rules.places(userHome, project).map((place) => pathsOf(place, files)))).flat();
  const read = await Promise.all(paths.map((path) => readOne(rules, files, path)));
  return read.filter((settings): settings is SettingsDeny => settings !== undefined);
}

/**
 * The secret deny `lines` (the host's lines for the platform) no readable file holds, word for word (spaces at either
 * end aside), in their order. A deny rule in any file a session reads applies to it, so the files count as one list.
 */
export function missingDenyLines(read: readonly SettingsDeny[], lines: readonly string[]): string[] {
  const held = new Set(read.flatMap((settings) => (settings.kind === 'deny' ? settings.deny.map((rule) => rule.trim()) : [])));
  return lines.filter((line) => !held.has(line));
}
