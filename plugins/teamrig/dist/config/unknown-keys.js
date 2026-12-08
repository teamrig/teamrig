import { isRecord } from "../core/guards.js";
import { definitionsOf, resolvedNode } from "./settings.js";
/**
 * The keys of a team config that its schema does not describe (T5950): a local config keeps them, as a newer teamrig
 * may read them, but `team import` refuses them, so a bundle brings in no setting this teamrig cannot show. A key is
 * described when its object's schema lists it under `properties`, or when that object takes any key by an
 * `additionalProperties` schema or `true`; a node this walk cannot follow (`oneOf`, `anyOf`) passes as described.
 * A key starting with `_` that its object does not describe is a comment (`_note`), at any depth: the loader ignores
 * it as it does any key it does not read, so it holds no setting and never stops an import (T6781). In a map it is
 * still an entry, checked like any other.
 */
export function unknownConfigKeys(schema, raw) {
    const definitions = definitionsOf(schema);
    const unknown = [];
    const walk = (node, value, path) => {
        if (node === undefined) {
            return;
        }
        if (Array.isArray(value)) {
            const items = resolvedNode(node['items'], definitions);
            value.forEach((item, index) => walk(items, item, `${path}[${index}]`));
            return;
        }
        if (!isRecord(value) || (node['properties'] === undefined && node['additionalProperties'] === undefined)) {
            return;
        }
        const properties = isRecord(node['properties']) ? node['properties'] : {};
        const extra = node['additionalProperties'];
        for (const [key, child] of Object.entries(value)) {
            const at = path === '' ? key : `${path}.${key}`;
            if (Object.hasOwn(properties, key)) {
                walk(resolvedNode(properties[key], definitions), child, at);
            }
            else if (isRecord(extra)) {
                walk(resolvedNode(extra, definitions), child, at);
            }
            else if (extra !== true && !isCommentKey(key)) {
                unknown.push(at);
            }
        }
    };
    walk(schema, raw, '');
    return unknown;
}
/** Whether a config key is a comment: one starting with `_`, which no setting's name does. */
export function isCommentKey(key) {
    return key.startsWith('_');
}
