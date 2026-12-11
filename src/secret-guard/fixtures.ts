import { ASSIGNED_SECRET } from '../core/secret-patterns.ts';
import type { FoundSecret } from './redactor.ts';

/**
 * A likely test fixture (T5803, security's bounds N1-N7 in T5789): a quoted literal given to a secret-like name, read
 * from a test file the call itself names, short and holding a test marker as a whole word. Such a hit is still masked;
 * only its rotation task is skipped, and its incident line is marked a fixture. Every bound here is deliberately
 * narrow: one real secret in a test folder that slipped through would never be rotated.
 */

/**
 * Where a result came from, as the call names it, never as its text claims: a file by the call's own path and where
 * its links resolve (undefined when that failed), or a search's output texts, whose match lines open with the file
 * each match is in. A shell result has none: it never qualifies.
 */
export type FixtureSource =
  | { readonly from: 'file'; readonly path: string; readonly resolved: string | undefined }
  | { readonly from: 'search'; readonly texts: readonly string[] };

/** The longest value that may be a fixture: a provider's test-mode key (about 100 characters) is a real credential (N5). */
export const MAX_FIXTURE_LENGTH = 40;

/** The words that mark a value as made up for a test, each matched as a whole token of the value (N4). */
const MARKERS: ReadonlySet<string> = new Set(['test', 'dummy', 'fake', 'fixture', 'example', 'mock', 'sample']);

/** A path segment that holds tests (N3). */
const TEST_SEGMENTS: ReadonlySet<string> = new Set(['__tests__', 'test', 'tests', 'spec', 'fixtures']);

/** A test file's name (`a.test.ts`, `b.spec.js`). */
const TEST_FILE = /\.(?:test|spec)\./;

/** A secret file's name the guard keeps even inside a test folder: `test/.env` holds real test-environment keys. */
const SECRET_FILE_NAME = /^(?:\.env|secrets\.|credentials\.)/i;

/**
 * A search match line's own path and line number, anchored at its start (`src/a.spec.ts:12:...`, `C:\r\a.test.ts:3:...`).
 * No whitespace in the path, and the number is required: a context line (`path-12-text`) or a line printed with no
 * number, whose own text could open like a path, never reads as one.
 */
const MATCH_LINE = /^((?:[A-Za-z]:)?[^\s:"'=]+):\d+:/;

/**
 * The kinds whose rotation task a result skips: the assigned-secret kind alone, and only when every secret of that
 * kind in the result qualifies (N6). `isSecretFile` is the guard's own secret-file rule for a path.
 */
export function fixtureKinds(
  secrets: readonly FoundSecret[],
  source: FixtureSource | undefined,
  isSecretFile: (path: string) => boolean,
): ReadonlySet<string> {
  if (source === undefined) return new Set();
  const assigned = secrets.filter(({ kind }) => kind === ASSIGNED_SECRET.description);
  if (assigned.length === 0) return new Set();
  const qualifies = (secret: FoundSecret): boolean => isFixtureValue(secret) && cameFromTest(secret.value, source, isSecretFile);
  return assigned.every(qualifies) ? new Set([ASSIGNED_SECRET.description]) : new Set();
}

/** True when the value was found by the assigned-secret shape alone (N1), is short (N5) and holds a marker (N4). */
function isFixtureValue({ value, shapes }: FoundSecret): boolean {
  return shapes.length === 1 && shapes[0] === ASSIGNED_SECRET.id && value.length <= MAX_FIXTURE_LENGTH && holdsMarker(value);
}

/** True when a token of `value`, split at `_`, `-`, `.` and case changes, is a marker word. */
export function holdsMarker(value: string): boolean {
  return valueTokens(value).some((token) => MARKERS.has(token.toLowerCase()));
}

/** The value's tokens: split at `_`, `-` and `.`, then at a lower-to-upper change (`fakeKey`) and before an upper case word (`TESTValue`). */
function valueTokens(value: string): string[] {
  return value
    .split(/[_.-]/)
    .flatMap((part) => part.split(/(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter((token) => token !== '');
}

/**
 * True when the call shows the value came from a test file (N2): a file whose path and resolved target are both test
 * paths, so a link in a test folder to a real config never qualifies, or search lines that each open with one.
 */
function cameFromTest(value: string, source: FixtureSource, isSecretFile: (path: string) => boolean): boolean {
  if (source.from === 'file') {
    return source.resolved !== undefined && isTestPath(source.path, isSecretFile) && isTestPath(source.resolved, isSecretFile);
  }
  const lines = source.texts.flatMap((text) => text.split(/\r?\n/)).filter((line) => line.includes(value));
  return lines.length > 0 && lines.every((line) => lineFromTest(line, value, isSecretFile));
}

/** True when a search line is a match line opening with a test file's path, and the value stands only after that prefix. */
function lineFromTest(line: string, value: string, isSecretFile: (path: string) => boolean): boolean {
  const match = MATCH_LINE.exec(line);
  const path = match?.[1];
  if (match === null || path === undefined) return false;
  return !match[0].includes(value) && isTestPath(path, isSecretFile);
}

/** True when `path` is a test file (N3) and never a secret file, even in a test folder. */
export function isTestPath(path: string, isSecretFile: (path: string) => boolean): boolean {
  const segments = path.split(/[\\/]/).filter((segment) => segment !== '');
  const name = segments.at(-1);
  if (name === undefined || SECRET_FILE_NAME.test(name) || isSecretFile(path)) return false;
  return TEST_FILE.test(name) || segments.slice(0, -1).some((segment) => TEST_SEGMENTS.has(segment));
}
