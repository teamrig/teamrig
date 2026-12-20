import type { PermissionsWorld, WorldRules } from '../conformance/index.ts';
import { isRecord, type JsonRecord } from '../plugin-api/index.ts';

const RULE = /^([^()]+)\(([\s\S]*)\)$/u;

interface Rule {
  readonly tool: string;
  readonly resource: string;
}

function parsedRule(line: string): Rule {
  const match = RULE.exec(line);
  const tool = match?.[1]?.trim();
  const resource = match?.[2];
  if (tool === undefined || tool === '' || resource === undefined) {
    throw new Error(`not a rule line: ${line}`);
  }
  return { tool, resource };
}

function toolOrder(allow: readonly Rule[], deny: readonly Rule[]): readonly string[] {
  const nodes: string[] = [];
  const incoming = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string): void => {
    if (from === to) return;
    const next = incoming.get(to) ?? new Set<string>();
    next.add(from);
    incoming.set(to, next);
  };
  for (const rule of [...allow, ...deny]) {
    if (!nodes.includes(rule.tool)) nodes.push(rule.tool);
  }
  for (const list of [allow, deny]) {
    const tools = list.map((rule) => rule.tool);
    for (let at = 1; at < tools.length; at += 1) {
      addEdge(tools[at - 1] ?? '', tools[at] ?? '');
    }
  }
  const out: string[] = [];
  const remaining = new Set(nodes);
  while (remaining.size > 0) {
    const next = nodes.find((tool) => remaining.has(tool) && ![...(incoming.get(tool) ?? [])].some((from) => remaining.has(from)));
    const chosen = next ?? [...remaining][0] ?? '';
    out.push(chosen);
    remaining.delete(chosen);
  }
  return out;
}

/** The legacy `permission` object for WorldRules, with tool keys ordered so both allow and deny read back in order. */
function permissionObjectOf(rules: WorldRules): JsonRecord {
  const allow = (rules.allow ?? []).map(parsedRule);
  const deny = (rules.deny ?? []).map(parsedRule);
  const entries = toolOrder(allow, deny).map((tool): [string, JsonRecord] => {
    const patterns = [
      ...allow.filter((rule) => rule.tool === tool).map((rule): [string, string] => [rule.resource, 'allow']),
      ...deny.filter((rule) => rule.tool === tool).map((rule): [string, string] => [rule.resource, 'deny']),
    ];
    return [tool, Object.fromEntries(patterns)];
  });
  return Object.fromEntries(entries);
}

function settingsOf(rules: WorldRules): JsonRecord {
  const permission = permissionObjectOf(rules);
  return Object.keys(permission).length === 0 ? {} : { permission };
}

function allowOf(settings: JsonRecord): readonly string[] | undefined {
  const permission = settings['permission'];
  if (!isRecord(permission)) return undefined;
  const lines: string[] = [];
  for (const [tool, value] of Object.entries(permission)) {
    if (!isRecord(value)) continue;
    for (const [resource, effect] of Object.entries(value)) {
      if (effect === 'allow') lines.push(`${tool}(${resource})`);
    }
  }
  return lines.length === 0 ? undefined : lines;
}

/** The OpenCode permissions world for the kit's conformance cases. */
export const opencodePermissionsWorld: PermissionsWorld = {
  settings: settingsOf,
  allowOf,
  routes: () => ({}),
  routesOf: () => undefined,
  allowRules: { wide: 'bash(*)', exact: 'bash(git status)' },
  blocking: (command) => ({ permission: { bash: { [command]: 'deny' } } }),
};
