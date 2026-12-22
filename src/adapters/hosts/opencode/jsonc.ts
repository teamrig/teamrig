import { isRecord, type JsonRecord } from '../../../plugin-api/index.ts';

/**
 * A small JSONC reader and text patcher for OpenCode's `opencode.json(c)` files: comments and trailing commas are
 * read, and a changed value is patched into the original text so comments, key order and every untouched rule stay
 * where the person wrote them.
 */

export const JSONC_NOT_AN_OBJECT = 'not a JSON object';

export interface JsoncObjectNode {
  readonly kind: 'object';
  readonly start: number;
  readonly end: number;
  readonly open: number;
  readonly close: number;
  readonly props: readonly JsoncProp[];
  readonly value: JsonRecord;
}

interface JsoncProp {
  readonly key: string;
  readonly keyStart: number;
  readonly value: JsoncNode;
}

interface JsoncArrayNode {
  readonly kind: 'array';
  readonly start: number;
  readonly end: number;
  readonly items: readonly JsoncNode[];
  readonly value: readonly unknown[];
}

interface JsoncPrimitiveNode {
  readonly kind: 'primitive';
  readonly start: number;
  readonly end: number;
  readonly value: unknown;
}

export type JsoncNode = JsoncObjectNode | JsoncArrayNode | JsoncPrimitiveNode;

export type JsoncParseAnswer =
  | { readonly ok: true; readonly node: JsoncObjectNode; readonly value: JsonRecord }
  | { readonly ok: false; readonly problem: string };

interface Cursor {
  at: number;
}

function fail(): never {
  throw new Error(JSONC_NOT_AN_OBJECT);
}

function skipTrivia(text: string, cursor: Cursor): void {
  for (;;) {
    const ch = text[cursor.at];
    if (ch === undefined) return;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\ufeff') {
      cursor.at += 1;
      continue;
    }
    if (ch === '/' && text[cursor.at + 1] === '/') {
      cursor.at += 2;
      while (cursor.at < text.length && text[cursor.at] !== '\n' && text[cursor.at] !== '\r') cursor.at += 1;
      continue;
    }
    if (ch === '/' && text[cursor.at + 1] === '*') {
      cursor.at += 2;
      const close = text.indexOf('*/', cursor.at);
      if (close === -1) fail();
      cursor.at = close + 2;
      continue;
    }
    return;
  }
}

function parseString(text: string, cursor: Cursor): { readonly start: number; readonly end: number; readonly value: string } {
  const start = cursor.at;
  if (text[start] !== '"') fail();
  let at = start + 1;
  while (at < text.length) {
    const ch = text[at];
    if (ch === '\\') {
      at += 2;
      continue;
    }
    if (ch === '"') {
      const raw = text.slice(start, at + 1);
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        fail();
      }
      if (typeof value !== 'string') fail();
      cursor.at = at + 1;
      return { start, end: cursor.at, value };
    }
    if (ch === '\n' || ch === '\r') fail();
    at += 1;
  }
  fail();
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u;
const LITERALS: readonly { readonly word: string; readonly value: unknown }[] = [
  { word: 'true', value: true },
  { word: 'false', value: false },
  { word: 'null', value: null },
];

function parseValue(text: string, cursor: Cursor): JsoncNode {
  skipTrivia(text, cursor);
  const start = cursor.at;
  const ch = text[start];
  if (ch === '{') return parseObject(text, cursor);
  if (ch === '[') return parseArray(text, cursor);
  if (ch === '"') {
    const string = parseString(text, cursor);
    return { kind: 'primitive', start: string.start, end: string.end, value: string.value };
  }
  for (const literal of LITERALS) {
    if (text.startsWith(literal.word, start)) {
      cursor.at = start + literal.word.length;
      return { kind: 'primitive', start, end: cursor.at, value: literal.value };
    }
  }
  const number = NUMBER.exec(text.slice(start));
  if (number !== null && number[0] !== '') {
    cursor.at = start + number[0].length;
    let value: unknown;
    try {
      value = JSON.parse(number[0]);
    } catch {
      fail();
    }
    return { kind: 'primitive', start, end: cursor.at, value };
  }
  fail();
}

function parseObject(text: string, cursor: Cursor): JsoncObjectNode {
  const open = cursor.at;
  cursor.at += 1;
  const props: JsoncProp[] = [];
  for (;;) {
    skipTrivia(text, cursor);
    if (text[cursor.at] === '}') {
      cursor.at += 1;
      return {
        kind: 'object',
        start: open,
        end: cursor.at,
        open,
        close: cursor.at - 1,
        props,
        value: Object.fromEntries(props.map((prop) => [prop.key, prop.value.value])),
      };
    }
    if (text[cursor.at] !== '"') fail();
    const keyStart = cursor.at;
    const key = parseString(text, cursor).value;
    skipTrivia(text, cursor);
    if (text[cursor.at] !== ':') fail();
    cursor.at += 1;
    const value = parseValue(text, cursor);
    props.push({ key, keyStart, value });
    skipTrivia(text, cursor);
    if (text[cursor.at] === ',') {
      cursor.at += 1;
      continue;
    }
    if (text[cursor.at] === '}') {
      cursor.at += 1;
      return {
        kind: 'object',
        start: open,
        end: cursor.at,
        open,
        close: cursor.at - 1,
        props,
        value: Object.fromEntries(props.map((prop) => [prop.key, prop.value.value])),
      };
    }
    fail();
  }
}

function parseArray(text: string, cursor: Cursor): JsoncArrayNode {
  const start = cursor.at;
  cursor.at += 1;
  const items: JsoncNode[] = [];
  for (;;) {
    skipTrivia(text, cursor);
    if (text[cursor.at] === ']') {
      cursor.at += 1;
      return { kind: 'array', start, end: cursor.at, items, value: items.map((item) => item.value) };
    }
    items.push(parseValue(text, cursor));
    skipTrivia(text, cursor);
    if (text[cursor.at] === ',') {
      cursor.at += 1;
      continue;
    }
    if (text[cursor.at] === ']') {
      cursor.at += 1;
      return { kind: 'array', start, end: cursor.at, items, value: items.map((item) => item.value) };
    }
    fail();
  }
}

/** Reads a JSONC object, comments and trailing commas allowed; any failure is the same problem and never quotes the text. */
export function parseJsoncObject(text: string): JsoncParseAnswer {
  try {
    const cursor: Cursor = { at: 0 };
    skipTrivia(text, cursor);
    if (text[cursor.at] !== '{') {
      return { ok: false, problem: JSONC_NOT_AN_OBJECT };
    }
    const node = parseObject(text, cursor);
    skipTrivia(text, cursor);
    if (cursor.at !== text.length) {
      return { ok: false, problem: JSONC_NOT_AN_OBJECT };
    }
    return { ok: true, node, value: node.value };
  } catch {
    return { ok: false, problem: JSONC_NOT_AN_OBJECT };
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameJson(item, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
  }
  return false;
}

/** A JSON value with two-space indentation, starting at `indent` columns. */
function prettyValue(value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const inner = value.map((item) => `${indent}  ${prettyValue(item, `${indent}  `)}`).join(',\n');
    return `[\n${inner}\n${indent}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    const inner = entries.map(([key, item]) => `${indent}  ${JSON.stringify(key)}: ${prettyValue(item, `${indent}  `)}`).join(',\n');
    return `{\n${inner}\n${indent}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Commas outside comments removed from a gap between two JSONC values; the text's comments stay as written. */
function withoutCommasInfo(segment: string): { readonly text: string; readonly comma: boolean } {
  let out = '';
  let comma = false;
  let at = 0;
  while (at < segment.length) {
    const ch = segment[at];
    if (ch === '/' && segment[at + 1] === '/') {
      const end = segment.indexOf('\n', at);
      const stop = end === -1 ? segment.length : end;
      out += segment.slice(at, stop);
      at = stop;
      continue;
    }
    if (ch === '/' && segment[at + 1] === '*') {
      const end = segment.indexOf('*/', at + 2);
      const stop = end === -1 ? segment.length : end + 2;
      out += segment.slice(at, stop);
      at = stop;
      continue;
    }
    if (ch === ',') comma = true;
    else out += ch;
    at += 1;
  }
  return { text: out, comma };
}

function withoutCommas(segment: string): string {
  return withoutCommasInfo(segment).text;
}

function lineIndentAt(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const before = text.slice(lineStart, at);
  return /^[ \t]*$/u.test(before) ? before : '';
}

function patchObject(text: string, node: JsoncObjectNode, oldObj: JsonRecord, newObj: JsonRecord): string {
  const multiline = text.slice(node.open, node.close + 1).includes('\n');
  const indent = node.props.length > 0 ? lineIndentAt(text, node.props[0]?.keyStart ?? node.open) : `${lineIndentAt(text, node.close)}  `;
  const original = node.props.map((prop, index) => ({
    prop,
    gap: text.slice(index === 0 ? node.open + 1 : (node.props[index - 1]?.value.end ?? node.open + 1), prop.keyStart),
  }));
  const byKey = new Map(original.map((entry) => [entry.prop.key, entry]));
  const keys = Object.keys(newObj).filter((key) => newObj[key] !== undefined);
  const kept = new Set(keys);
  // A removed property keeps the comments of its gap; an added property's bare gap goes with it, so taking out
  // what a writer added restores the person's text for added properties. A value the writer turned from a string
  // into an object stays an object (its caller cannot tell a string rule from an object holding its wildcard).
  const orphans = original
    .filter((entry) => !kept.has(entry.prop.key))
    .map((entry) => withoutCommas(entry.gap))
    .filter((gap) => /\/[/*]/u.test(gap))
    .join('');
  const lastEnd = node.props[node.props.length - 1]?.value.end ?? node.open + 1;
  const tail = withoutCommasInfo(text.slice(lastEnd, node.close));

  let out = '{';
  let first = true;
  for (const key of keys) {
    const entry = byKey.get(key);
    const value = newObj[key];
    let gap: string;
    let rawProp: string;
    if (entry === undefined) {
      gap = multiline ? `\n${indent}` : ' ';
      rawProp = `${JSON.stringify(key)}: ${prettyValue(value, indent)}`;
    } else {
      gap = withoutCommas(entry.gap);
      const rawValue = patchValue(text, entry.prop.value, oldObj[key], value);
      rawProp = `${text.slice(entry.prop.keyStart, entry.prop.value.start)}${rawValue}`;
    }
    if (first) {
      out += `${orphans}${gap}${rawProp}`;
      first = false;
    } else {
      out += `,${gap}${rawProp}`;
    }
  }
  if (first) {
    out += `${orphans}${tail.text}`;
  } else {
    if (tail.comma) out += ',';
    out += tail.text;
  }
  return `${out}}`;
}

function patchValue(text: string, node: JsoncNode, oldValue: unknown, newValue: unknown): string {
  if (sameJson(oldValue, newValue)) return text.slice(node.start, node.end);
  if (node.kind === 'object' && isRecord(oldValue) && isRecord(newValue)) {
    return patchObject(text, node, oldValue, newValue);
  }
  return prettyValue(newValue, lineIndentAt(text, node.start));
}

/**
 * The original JSONC text with only the values that differ in `next` patched in; comments, trailing commas and key
 * order stay as the person wrote them. Undefined when the root is not an object.
 */
export function patchJsoncText(text: string, node: JsoncObjectNode, original: JsonRecord, next: JsonRecord): string | undefined {
  if (!isRecord(next)) return undefined;
  return `${text.slice(0, node.start)}${patchValue(text, node, original, next)}${text.slice(node.end)}`;
}

/** A plain JSON record as OpenCode's config file would hold it: two-space JSON and a final line break. */
export function formatJsoncRecord(record: JsonRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}
