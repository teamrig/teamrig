import { isRecord, type JsonRecord } from '../core/guards.ts';
import { definitionsOf, resolvedNode } from './settings.ts';

/**
 * The keys of a team config that its schema does not describe (T5950): a local config keeps them, as a newer teamrig
 * may read them, but `team import` refuses them, so a bundle brings in no setting this teamrig cannot show. A key is
 * described when its object's schema lists it under `properties`, or when that object takes any key by an
 * `additionalProperties` schema or `true`; a node this walk cannot follow (`oneOf`, `anyOf`) passes as described.
 */
export function unknownConfigKeys(schema: JsonRecord, raw: JsonRecord): string[] {
  const definitions = definitionsOf(schema);
  const unknown: string[] = [];
  const walk = (node: JsonRecord | undefined, value: unknown, path: string): void => {
    if (node === undefined) {
      return;
    }
    if (Array.isArray(value)) {
      const items = resolvedNode(node['items'], definitions);
      value.forEach((item: unknown, index) => walk(items, item, `${path}[${index}]`));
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
      } else if (isRecord(extra)) {
        walk(resolvedNode(extra, definitions), child, at);
      } else if (extra !== true) {
        unknown.push(at);
      }
    }
  };
  walk(schema, raw, '');
  return unknown;
}
