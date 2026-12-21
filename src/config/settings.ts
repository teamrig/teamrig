import { isDeepStrictEqual } from 'node:util';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { LEAD_KEYS } from './lead-keys.ts';
import { OWNER_GATED_KEYS } from './owner-gated.ts';
import type { ConfigIssue } from './reader.ts';

/**
 * One key of the team config as a settings screen shows it: what the schema says of it, the value this team's file
 * holds, and whether `teamrig config set` may change it.
 */
export interface SettingRow {
  /** Dotted path from the config's top, e.g. `messages.maxLines`. */
  readonly path: string;
  /** The top-level key it sits under, e.g. `messages`. */
  readonly group: string;
  /** The schema's type: string, integer, number, boolean, array or object. */
  readonly type: string;
  /** For an array, the type of its items. */
  readonly items?: string;
  /** The values it may take: the schema's enum, or every choice of an `anyOf` of choices (`true`, `false` or `"lead"`). */
  readonly enum?: readonly unknown[];
  readonly min?: number;
  readonly max?: number;
  /** The value as this team's file holds it, else the default; absent when neither exists. */
  readonly value?: unknown;
  readonly default?: unknown;
  /** The value equals the default, written or not. */
  readonly isDefault: boolean;
  /** The schema's description. */
  readonly meaning: string;
  readonly editable: boolean;
  /** The owner gate a change of it falls under; the owner decides it, never a session. */
  readonly gatedBy?: string;
  /** Why a row that is not editable is not, in plain words. */
  readonly readOnly?: string;
  /** What `config validate` finds wrong in its value: the key is read as its default until it is fixed. */
  readonly problem?: string;
}

/**
 * Keys whose change is an owner gate (core rule 6), named with their gate: the budget, what spends more of it, the
 * host's shared resources, and everything that grants, guards or takes away what a session may do. A path matches its
 * own entry or the nearest one above it; every top-level `<name>Guard` is a permissions gate too (GUARD_KEY), and so is
 * every key the config guard refuses (OWNER_GATED_KEYS) that this map does not name. Only the gate's name rests on
 * this map: a key on neither it nor LEAD_KEYS is the owner's all the same.
 */
const GATED_KEYS: ReadonlyMap<string, string> = new Map([
  ['budget', 'budget'],
  ['priorities.allocation', 'budget'],
  // Whether a class past its share may take the share no other class of its owner's work uses (#2769).
  ['priorities.allocationPolicy', 'budget'],
  ['burst', 'budget'],
  ['hiring.policy', 'budget'],
  // The model and effort range sets what each session's turns cost (T391).
  ['policy', 'budget'],
  ['permissions', 'permissions'],
  ['prompts', 'permissions'],
  ['exec', 'permissions'],
  ['readonlyShell', 'permissions'],
  ['leadBoundary', 'permissions'],
  ['ownerGates', 'permissions'],
  ['securityGates', 'permissions'],
  ['register.ownerSource', 'permissions'],
  ['register.secretPatterns', 'permissions'],
  ['skills.forbidFrontmatter', 'permissions'],
  ['commits.gate', 'permissions'],
  // A program and its arguments that teamrig runs after a restart ends a session.
  ['refresh.endCommand', 'permissions'],
  // Where the owner's pages go and after how long: a change can silence the pager (core rule 12).
  ['alerts', 'permissions'],
  // The host lock every team shares, its memory gate and admission order, and the memory a new session may take.
  ['delivery.queue', 'resource changes'],
  ['open.headroom', 'resource changes'],
  ['open.idle', 'resource changes'],
  // The sandbox and approval each session starts under: a looser one widens what the session may do (T6012).
  ['open.restriction', 'permissions'],
]);

/** Folders teamrig keeps state, ledgers, handovers and skills in: moving one leaves its records behind. */
const FOLDER_KEYS: ReadonlySet<string> = new Set(['paths.state', 'paths.inbox', 'paths.skills', 'delivery.dir', 'refresh.handoverDir']);
const FOLDER_NOTE = 'a folder teamrig keeps records in: set it when the team is made, or in config.json';
const UNLISTED_NOTE = 'not on the list of keys the lead may set: the owner decides it, in config.json';

/** The roster: who is on the team and what each holds, which only its own commands change. */
const ROSTER_KEYS: ReadonlySet<string> = new Set(['team', 'sessions', 'names', 'leads', 'roles']);
const ROSTER_NOTE = 'the roster: changed only by teamrig hire, retire, rename, promote and demote';
const VERSION_NOTE = 'the config format: teamrig config migrate writes it';
const STRUCTURE_NOTE = 'a list of records or a map: edit it in config.json or with its own command';
const ENTRY_NOTE = 'an entry of a map: edit it in config.json or with its own command';
const SKIPPED_KEYS: ReadonlySet<string> = new Set(['$schema']);

/**
 * Every key the schema describes, in its order, read against the team's file (`raw`) and its problems. A key is
 * editable only when it is on `leadKeys` and no gate, roster, folder or structure rule holds it.
 */
export function settingRows(
  schema: JsonRecord,
  raw: JsonRecord,
  issues: readonly ConfigIssue[],
  leadKeys: ReadonlySet<string> = LEAD_KEYS,
): readonly SettingRow[] {
  const rows: SettingRow[] = [];
  eachSetting(schema, raw, (path, group, node, written) => rows.push(rowOf(path, group, node, written, issues, leadKeys)));
  return rows;
}

/**
 * Each row's own schema node by the row's path, a `$ref` resolved: where a caller reads what a row does not carry,
 * such as a keyword only it knows or the shape of the value's own keys.
 */
export function settingNodes(schema: JsonRecord): ReadonlyMap<string, JsonRecord> {
  const nodes = new Map<string, JsonRecord>();
  eachSetting(schema, {}, (path, _group, node) => nodes.set(path, node));
  return nodes;
}

/** The schema's shared types, which a `$ref` names one of. */
export function definitionsOf(schema: JsonRecord): JsonRecord {
  return isRecord(schema['$defs']) ? schema['$defs'] : {};
}

/** Every key the schema describes, in its order, with the value `raw` holds at it: objects that list keys are walked into. */
function eachSetting(schema: JsonRecord, raw: JsonRecord, visit: (path: string, group: string, node: JsonRecord, written: unknown) => void): void {
  const definitions = definitionsOf(schema);
  const walk = (properties: JsonRecord, parent: string, group: string | undefined, values: JsonRecord): void => {
    for (const [key, child] of Object.entries(properties)) {
      const path = parent === '' ? key : `${parent}.${key}`;
      const node = resolvedNode(child, definitions);
      if (node === undefined || SKIPPED_KEYS.has(path)) {
        continue;
      }
      const top = group ?? key;
      const nested = isRecord(node['properties']) ? node['properties'] : undefined;
      if (node['type'] === 'object' && nested !== undefined && Object.keys(nested).length > 0) {
        const below = values[key];
        walk(nested, path, top, isRecord(below) ? below : {});
        continue;
      }
      visit(path, top, node, values[key]);
    }
  };
  if (isRecord(schema['properties'])) {
    walk(schema['properties'], '', undefined, raw);
  }
}

/** The rows at `path` or under it; empty when the schema has no such key. */
export function rowsUnder(rows: readonly SettingRow[], path: string): readonly SettingRow[] {
  return rows.filter((row) => row.path === path || row.path.startsWith(`${path}.`));
}

/**
 * The rows at `path` or under it when the path runs through an entry of a map the team's file holds, such as
 * `delivery.repos.<name>.shipTool`: settingRows lists such a map as one row, so its entries' keys are found only here.
 * Empty for an entry the file does not hold, a path with no map entry in it, or a key the schema does not describe.
 * The rows are read-only: an entry is edited in config.json or with its own command.
 */
export function entryRows(schema: JsonRecord, raw: JsonRecord, issues: readonly ConfigIssue[], path: string): readonly SettingRow[] {
  const definitions = definitionsOf(schema);
  const parts = path.split('.');
  const group = parts[0] ?? path;
  let node: JsonRecord | undefined = { type: 'object', properties: isRecord(schema['properties']) ? schema['properties'] : {} };
  let value: unknown = raw;
  let throughEntry = false;
  for (const part of parts) {
    const properties = node !== undefined && isRecord(node['properties']) ? node['properties'] : {};
    const entry = node === undefined ? undefined : node['additionalProperties'];
    const values = isRecord(value) ? value : {};
    if (Object.hasOwn(properties, part)) {
      node = resolvedNode(properties[part], definitions);
    } else if (isRecord(entry) && Object.hasOwn(values, part)) {
      node = resolvedNode(entry, definitions);
      throughEntry = true;
    } else {
      return [];
    }
    value = values[part];
  }
  if (!throughEntry || node === undefined) {
    return [];
  }
  const rows: SettingRow[] = [];
  const walk = (at: string, here: JsonRecord, written: unknown): void => {
    const nested = isRecord(here['properties']) ? here['properties'] : undefined;
    if (here['type'] !== 'object' || nested === undefined || Object.keys(nested).length === 0) {
      rows.push(rowOf(at, group, here, written, issues, new Set(), ENTRY_NOTE));
      return;
    }
    const values = isRecord(written) ? written : {};
    for (const [key, child] of Object.entries(nested)) {
      const resolved = resolvedNode(child, definitions);
      if (resolved !== undefined) {
        walk(`${at}.${key}`, resolved, values[key]);
      }
    }
  };
  walk(path, node, value);
  return rows;
}

function rowOf(
  path: string,
  group: string,
  node: JsonRecord,
  written: unknown,
  issues: readonly ConfigIssue[],
  leadKeys: ReadonlySet<string>,
  unlisted: string = UNLISTED_NOTE,
): SettingRow {
  const fallback = node['default'];
  const value = written === undefined ? fallback : written;
  const anyOf = anyOfChoices(node);
  const choices = anyOf ?? (Array.isArray(node['enum']) ? node['enum'] : undefined);
  const type = typeOf(anyOf === undefined ? node : { enum: anyOf });
  const items = isRecord(node['items']) ? typeOf(node['items']) : undefined;
  const gatedBy = gateOf(path);
  // A roster key (roles) is owner-gated too, but its note names the commands that change it.
  const readOnly =
    gatedBy !== undefined && !ROSTER_KEYS.has(group)
      ? `owner gate: ${gatedBy}`
      : (readOnlyNote(path, group, type, items) ?? (leadKeys.has(path) ? undefined : unlisted));
  const problem = issues.find((issue) => isAtOrUnder(issue.path, path));
  return {
    path,
    group,
    type,
    ...(items === undefined ? {} : { items }),
    ...(choices === undefined ? {} : { enum: choices }),
    ...boundsOf(node),
    ...(value === undefined ? {} : { value }),
    ...(fallback === undefined ? {} : { default: fallback }),
    isDefault: written === undefined || isDeepStrictEqual(written, fallback),
    meaning: typeof node['description'] === 'string' ? node['description'] : '',
    editable: readOnly === undefined,
    ...(gatedBy === undefined ? {} : { gatedBy }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(problem === undefined ? {} : { problem: problem.message }),
  };
}

function readOnlyNote(path: string, group: string, type: string, items: string | undefined): string | undefined {
  if (ROSTER_KEYS.has(group)) {
    return ROSTER_NOTE;
  }
  if (path === 'configVersion') {
    return VERSION_NOTE;
  }
  if (FOLDER_KEYS.has(path)) {
    return FOLDER_NOTE;
  }
  if (isStructure(type, items)) {
    return STRUCTURE_NOTE;
  }
  return undefined;
}

/** A key that holds entries or fields, not one value `config set` reads from a word. */
function isStructure(type: string, items: string | undefined): boolean {
  return type === 'object' || (type === 'array' && (items === 'object' || items === 'array'));
}

/**
 * Whether a row is read-only only because it is an owner gate, and holds one value a word gives: such a key the owner
 * may set through `config set` with their key's own proof (T5900 S4). A roster key keeps its own commands, and a
 * structure stays read-only, gate or not.
 */
export function isOwnerSettable(row: SettingRow): boolean {
  return row.gatedBy !== undefined && row.readOnly === `owner gate: ${row.gatedBy}` && !isStructure(row.type, row.items);
}

const GUARD_KEY = /^[a-z][A-Za-z]*Guard$/;

/**
 * Whether a problem in the team config stops every write until it is fixed: one on a key that grants, guards or takes
 * away what a session may do, whose default might be looser than what the owner meant. A problem elsewhere, a budget
 * or resource key among them, reads as its default with a warning, so one typo never locks the team out of recording
 * its work or messaging (#3768).
 */
export function blocksWrites(issue: ConfigIssue): boolean {
  return gateOf(issue.path.replace(/\[\d+\]/g, '')) === 'permissions';
}

function gateOf(path: string): string | undefined {
  const parts = path.split('.');
  if (GUARD_KEY.test(parts[0] ?? '')) {
    return 'permissions';
  }
  for (let length = parts.length; length > 0; length -= 1) {
    const gate = GATED_KEYS.get(parts.slice(0, length).join('.'));
    if (gate !== undefined) {
      return gate;
    }
  }
  // A key the config guard refuses a session writing is a permission, by the guard's own list (#1470).
  return OWNER_GATED_KEYS.some((keyPath) => keyPath.every((part, index) => parts[index] === part)) ? 'permissions' : undefined;
}

/** A node, or the `$defs` entry its `$ref` names, its own description kept over the definition's. */
export function resolvedNode(node: unknown, definitions: JsonRecord): JsonRecord | undefined {
  if (!isRecord(node)) {
    return undefined;
  }
  const ref = node['$ref'];
  if (typeof ref !== 'string') {
    return node;
  }
  const target = definitions[ref.replace(/^#\/\$defs\//, '')];
  return isRecord(target) ? { ...target, ...node } : node;
}

/**
 * Every choice of a key the schema gives as an `anyOf` whose each branch is a boolean or an enum of plain values, such
 * as refresh.autoRestart's true, false or "lead": one value a word gives, so `config set` reads it like an enum (#3426).
 * Undefined for any other node, so a key that may also hold a list or a map (levels.names) stays a structure.
 */
function anyOfChoices(node: JsonRecord): readonly unknown[] | undefined {
  const branches: unknown = node['anyOf'];
  if (!Array.isArray(branches) || branches.length === 0) {
    return undefined;
  }
  const choices: unknown[] = [];
  for (const branch of branches) {
    const values = branchChoices(branch);
    if (values === undefined) {
      return undefined;
    }
    choices.push(...values.filter((value) => !choices.includes(value)));
  }
  return choices;
}

function branchChoices(branch: unknown): readonly unknown[] | undefined {
  if (!isRecord(branch)) {
    return undefined;
  }
  const values: unknown = branch['enum'];
  if (values === undefined) {
    return branch['type'] === 'boolean' ? [true, false] : undefined;
  }
  return Array.isArray(values) && values.length > 0 && values.every(isPlainValue) ? values : undefined;
}

function isPlainValue(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** The schema's type, or the type its enum's values share when it names none. */
function typeOf(node: JsonRecord): string {
  const stated = node['type'];
  if (typeof stated === 'string') {
    return stated;
  }
  const choices = node['enum'];
  if (Array.isArray(choices) && choices.length > 0) {
    const kinds = new Set(choices.map((choice) => (Number.isInteger(choice) ? 'integer' : typeof choice)));
    return kinds.size === 1 ? [...kinds][0] ?? 'string' : 'string';
  }
  return 'object';
}

function boundsOf(node: JsonRecord): { readonly min?: number; readonly max?: number } {
  const min = node['minimum'];
  const max = node['maximum'];
  return { ...(typeof min === 'number' ? { min } : {}), ...(typeof max === 'number' ? { max } : {}) };
}

/** `register.priorities[2].name` is under `register.priorities`, `delivery.repos.api` under `delivery.repos`. */
function isAtOrUnder(issuePath: string, path: string): boolean {
  return issuePath === path || issuePath.startsWith(`${path}.`) || issuePath.startsWith(`${path}[`);
}
