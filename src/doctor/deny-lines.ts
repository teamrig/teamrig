import type { Files } from '../core/files.ts';
import { pathKey } from '../core/paths.ts';
import type { HostDenyRules, HostRulesPlace, PermissionsAnswer } from '../ports/host/permissions.ts';

/**
 * The deny lines that keep a session's tools off the well-known credential homes come from the host
 * (`HostPermissions.denyLines`). A deny line beats any hook's allow and the AI CLI's automatic approval, so it holds
 * where a read-only allow hook would approve `cat` of a secret file. `teamrig install` adds them where the host edits
 * its deny lines (`HostDenyRules.edit`); doctor and `check` print the missing ones, with that command or, where the
 * host cannot edit them, what the user adds and where, as the host's `denyRules` say.
 */

/**
 * A file a session reads deny rules from, as `readDenyRules` finds it: `deny` holds its deny rules (empty when it has
 * none), `unreadable` is a file the AI CLI could not read either, with the host's problem, never its text. `loads` is
 * its place's (`HostRulesPlace`).
 */
export type SettingsDeny = { readonly path: string; readonly loads: HostRulesPlace['loads'] } & (
  | { readonly kind: 'deny'; readonly deny: readonly string[] }
  | { readonly kind: 'unreadable'; readonly problem: string }
);

/** A file of a place, as the host names it, with when the host loads it and the place it came from. */
interface RulesFile {
  readonly path: string;
  readonly loads: HostRulesPlace['loads'];
  readonly place: HostRulesPlace;
}

function withLoads(place: HostRulesPlace, loads: HostRulesPlace['loads']): HostRulesPlace {
  return place.kind === 'file'
    ? { kind: 'file', loads, path: place.path }
    : { kind: 'folder', loads, folder: place.folder, pathOf: place.pathOf };
}

/** A file a session reads rules from, with its text as it stands. */
export interface PlacedText extends RulesFile {
  readonly text: string;
}

async function textOf(files: Files, file: RulesFile): Promise<PlacedText | undefined> {
  const text = await files.read(file.path);
  return text === undefined ? undefined : { ...file, text };
}

/** The files of one place: the file itself, or each file of the folder the host loads, by name order. */
async function filesOf(place: HostRulesPlace, files: Files): Promise<RulesFile[]> {
  if (place.kind === 'file') {
    return [{ place, path: place.path, loads: place.loads }];
  }
  const names = [...(await files.list(place.folder))].sort();
  return names.flatMap((name) => {
    const path = place.pathOf(name);
    return path === undefined ? [] : [{ place, path, loads: place.loads }];
  });
}

/**
 * Each file once, at its first place and spelling: a project folder that is the home folder names the person's own
 * settings file again as the project's, and on `platform` two spellings (case, `/` or `\` on Windows) can name one
 * file. A file any of its places always loads counts as always loaded.
 */
function onceEach(found: readonly RulesFile[], platform: NodeJS.Platform): RulesFile[] {
  const byKey = new Map<string, RulesFile>();
  for (const file of found) {
    const key = pathKey(file.path, platform);
    const seen = byKey.get(key);
    if (seen === undefined || (seen.loads !== 'always' && file.loads === 'always')) {
      byKey.set(key, seen === undefined ? file : { ...seen, loads: 'always', place: withLoads(seen.place, 'always') });
    }
  }
  return [...byKey.values()];
}

/**
 * The text of each file a session started in `project` on `platform` reads rules from, in the order the host's places
 * give, each file once. A missing file or folder is left out; it only reads.
 */
export async function readPlacedTexts(rules: Pick<HostDenyRules, 'places'>, files: Files, userHome: string, project: string, platform: NodeJS.Platform): Promise<PlacedText[]> {
  const found = onceEach((await Promise.all(rules.places(userHome, project).map((place) => filesOf(place, files)))).flat(), platform);
  const read = await Promise.all(found.map((file) => textOf(files, file)));
  return read.filter((placed): placed is PlacedText => placed !== undefined);
}

/** The deny rules of each file a session started in `project` reads, as {@link readPlacedTexts} finds them. */
export async function readDenyRules(rules: HostDenyRules, files: Files, userHome: string, project: string, platform: NodeJS.Platform): Promise<SettingsDeny[]> {
  return (await readPlacedTexts(rules, files, userHome, project, platform)).map(({ path, loads, text }): SettingsDeny => {
    const read = rules.read(text);
    return read.ok ? { kind: 'deny', path, loads, deny: read.value } : { kind: 'unreadable', path, loads, problem: read.problem };
  });
}

/** The host's effective deny lines read across every placed file in load order, or undefined on a host without `effective`. */
export async function readEffectiveDenyLines(
  rules: Pick<HostDenyRules, 'places' | 'effective'>,
  files: Files,
  userHome: string,
  project: string,
  platform: NodeJS.Platform,
): Promise<PermissionsAnswer<readonly string[]> | undefined> {
  const effective = rules.effective;
  if (effective === undefined) {
    return undefined;
  }
  const texts = await readPlacedTexts(rules, files, userHome, project, platform);
  return effective(texts.map(({ place, text }) => ({ place, text })));
}

/**
 * The secret deny `lines` (the host's lines for the platform) no readable file the host always loads holds, word for
 * word (spaces at either end aside), in their order. A deny rule in any file a session reads applies to it, so the
 * files count as one list; a `trusted-project` file may not load, so its rules count for none. On a host where one
 * unreadable file drops them all (`unreadableDropsAll`), a single unreadable file leaves every line missing. On a host
 * whose later rule overrides an earlier deny (`effective`), the lines that still hold are that result instead, and a
 * problem from it leaves every line missing.
 */
export function missingDenyLines(
  read: readonly SettingsDeny[],
  lines: readonly string[],
  unreadableDropsAll: boolean,
  effective?: PermissionsAnswer<readonly string[]>,
): string[] {
  if (unreadableDropsAll && read.some((settings) => settings.kind === 'unreadable')) {
    return [...lines];
  }
  const held =
    effective === undefined
      ? new Set(read.flatMap((settings) => (settings.kind === 'deny' && settings.loads === 'always' ? settings.deny.map((rule) => rule.trim()) : [])))
      : new Set(effective.ok ? effective.value.map((rule) => rule.trim()) : []);
  return lines.filter((line) => !held.has(line));
}
