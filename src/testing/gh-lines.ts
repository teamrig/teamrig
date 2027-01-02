import type { GhResult } from '../adapters/connectors/github/gh.ts';

/** How the fakes of GitHub read a `gh` command line and word its answers, shared by each part of the fake repository. */

/** What gh prints for a path GitHub does not hold, or does not show. */
export const NOT_FOUND: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };

/** A line that went well, printing `body` as JSON. */
export function ok(body: unknown = {}): GhResult {
  return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(body), stderr: '' };
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * The fields a JSON request body on stdin holds, as `gh api --input -` sends it: a string as one field, a list of
 * strings as one `key[]` field per item, as `-f key[]=` would name them; undefined for any other value or no JSON object.
 */
function inputFieldsOf(input: string | undefined): [string, string][] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input ?? '');
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const entries: readonly [string, unknown][] = Object.entries(parsed);
  const pairs: [string, string][] = [];
  for (const [key, value] of entries) {
    if (typeof value === 'string') {
      pairs.push([key, value]);
    } else if (isStringList(value)) {
      value.forEach((item) => pairs.push([`${key}[]`, item]));
    } else {
      return undefined;
    }
  }
  return pairs;
}

/**
 * The fields of a command line after its method, in order: its `-f`/`-F` pairs, or the JSON body on stdin when the
 * line is `--input -` alone; undefined when a pair is not `key=value` or the body is not one this fake reads.
 */
export function fieldsOf(args: readonly string[], input: string | undefined): [string, string][] | undefined {
  if (args.length === 2 && args[0] === '--input' && args[1] === '-') {
    return inputFieldsOf(input);
  }
  const pairs: [string, string][] = [];
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    const pair = args[at + 1];
    const equals = pair?.indexOf('=') ?? -1;
    if ((flag !== '-f' && flag !== '-F') || pair === undefined || equals < 1) {
      return undefined;
    }
    pairs.push([pair.slice(0, equals), pair.slice(equals + 1)]);
  }
  return pairs;
}

/** Every value the fields give for `key`, in order. */
export function valuesOf(fields: readonly [string, string][], key: string): string[] {
  return fields.filter(([name]) => name === key).map(([, value]) => value);
}
