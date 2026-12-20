import { isRecord, isStringArray } from "../../core/guards.js";
/** What a JSON settings text that is not an object reads as; it never quotes the text, which can hold a credential. */
export const NOT_A_JSON_OBJECT = 'not a JSON object';
/** The text as a JSON object, a leading byte order mark skipped, else the problem. */
export function parseJsonObject(text) {
    let parsed;
    try {
        parsed = JSON.parse(text.replace(/^\ufeff/, ''));
    }
    catch {
        return { ok: false, problem: NOT_A_JSON_OBJECT };
    }
    return isRecord(parsed) ? { ok: true, value: parsed } : { ok: false, problem: NOT_A_JSON_OBJECT };
}
/** Settings as a JSON settings host writes them: two-space JSON and a final line break. */
export function formatJsonObject(record) {
    return `${JSON.stringify(record, null, 2)}\n`;
}
/** The permissions document of a host that keeps its rules in a JSON settings file at `path`. */
export function jsonSettingsDocument(path, backupName) {
    return { path, backupName, backupExtension: '.json', parse: parseJsonObject, format: formatJsonObject };
}
/**
 * The deny rules of a host that keeps them in JSON settings files: the person's own file, each settings file of the
 * project folder, and any extra places `options.extraPlaces` names, read through `deny` (the port's own
 * `read(...).deny`) and, when `options.blockRules` is given, its per-file block-rule reader; a missing line goes into
 * the `setting` list of the person's own file. Each file loads with the session, and one that is no JSON object is
 * skipped alone.
 */
export function jsonSettingsDenyRules(paths, deny, setting, options) {
    const readBlocks = options?.blockRules;
    const extraPlaces = options?.extraPlaces;
    return {
        places: (userHome, project) => [
            ...[paths.userSettings(userHome), ...paths.folderSettings(project).map((file) => file.path)].map((path) => ({ kind: 'file', path, loads: 'always' })),
            ...(extraPlaces === undefined ? [] : extraPlaces(userHome, project)),
        ],
        unreadableDropsAll: false,
        read: (text) => {
            const settings = parseJsonObject(text);
            return settings.ok ? { ok: true, value: deny(settings.value) } : settings;
        },
        ...(readBlocks === undefined
            ? {}
            : {
                blockRules: (text, program) => {
                    const settings = parseJsonObject(text);
                    return settings.ok ? { ok: true, value: readBlocks(settings.value, program) } : settings;
                },
            }),
        addTo: (userHome) => paths.userSettings(userHome),
        howToAdd: (file, lines) => `paste these into the ${setting} list of ${file} yourself: ${JSON.stringify(lines)}`,
    };
}
/**
 * The deny edit of a JSON settings file whose deny rules are the `listKey` text list of its `objectKey` object: an
 * added line goes after the person's own, every other key kept; a file that is no JSON object, or whose object or list
 * has another shape, is a problem the core words, never a file it rewrites.
 */
export function jsonDenyListEdit(objectKey, listKey) {
    const change = (text, next) => {
        const settings = text === undefined ? { ok: true, value: {} } : parseJsonObject(text);
        if (!settings.ok)
            return settings;
        const rules = settings.value[objectKey] ?? {};
        if (!isRecord(rules))
            return { ok: false, problem: `${objectKey} is not an object` };
        const list = rules[listKey] ?? [];
        if (!isStringArray(list))
            return { ok: false, problem: `${objectKey}.${listKey} is not a list of texts` };
        const changed = next(list);
        if (changed.length === list.length && text !== undefined)
            return { ok: true, value: text };
        return { ok: true, value: formatJsonObject({ ...settings.value, [objectKey]: { ...rules, [listKey]: [...changed] } }) };
    };
    return {
        add: (text, lines) => change(text, (list) => [...list, ...lines.filter((line, at) => !list.includes(line) && lines.indexOf(line) === at)]),
        remove: (text, lines) => change(text, (list) => list.filter((line) => !lines.includes(line))),
    };
}
