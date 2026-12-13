import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { HostPaths } from './paths.ts';
import type { HostDenyRules, PermissionsAnswer, PermissionsDocument } from './permissions.ts';

/** What a JSON settings text that is not an object reads as; it never quotes the text, which can hold a credential. */
export const NOT_A_JSON_OBJECT = 'not a JSON object';

/** The text as a JSON object, a leading byte order mark skipped, else the problem. */
export function parseJsonObject(text: string): PermissionsAnswer<JsonRecord> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    return { ok: false, problem: NOT_A_JSON_OBJECT };
  }
  return isRecord(parsed) ? { ok: true, value: parsed } : { ok: false, problem: NOT_A_JSON_OBJECT };
}

/** Settings as a JSON settings host writes them: two-space JSON and a final line break. */
export function formatJsonObject(record: JsonRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** The permissions document of a host that keeps its rules in a JSON settings file at `path`. */
export function jsonSettingsDocument(path: (userHome: string) => string, backupName: string): PermissionsDocument {
  return { path, backupName, backupExtension: '.json', parse: parseJsonObject, format: formatJsonObject };
}

/**
 * The deny rules of a host that keeps them in JSON settings files: the person's own file, then each settings file of
 * the project folder, read through `deny` (the port's own `read(...).deny`); a missing line goes into the `setting`
 * list of the person's own file. Each file loads with the session, and one that is no JSON object is skipped alone.
 */
export function jsonSettingsDenyRules(paths: Pick<HostPaths, 'userSettings' | 'folderSettings'>, deny: (settings: JsonRecord) => readonly string[], setting: string): HostDenyRules {
  return {
    places: (userHome, project) =>
      [paths.userSettings(userHome), ...paths.folderSettings(project).map((file) => file.path)].map((path) => ({ kind: 'file', path, loads: 'always' })),
    unreadableDropsAll: false,
    read: (text) => {
      const settings = parseJsonObject(text);
      return settings.ok ? { ok: true, value: deny(settings.value) } : settings;
    },
    addTo: (userHome) => paths.userSettings(userHome),
    howToAdd: (file, lines) => `paste these into the ${setting} list of ${file} yourself: ${JSON.stringify(lines)}`,
  };
}
