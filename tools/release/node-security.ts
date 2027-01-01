import { isRecord, stringField } from '../../src/core/guards.ts';
import type { Files } from '../../src/core/files.ts';
import type { HttpClient } from '../../src/core/http.ts';
import type { Clock } from '../../src/core/lock.ts';
import type { NodeSecurityRow } from '../../src/requirements/node-security.ts';
import { isOlder, parseVersion, type Version, versionText } from '../../src/requirements/requirements.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';

/** Node.js's own list of its releases, each marked when it is a security release. */
export const NODE_INDEX_URL = 'https://nodejs.org/dist/index.json';

/** The only version and date forms read from the index; a row is then written from their numbers, never from its text. */
const RELEASE = /^v\d+\.\d+\.\d+$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

export interface NodeSecurityPorts {
  readonly http: HttpClient;
  readonly clock: Clock;
  readonly files: Pick<Files, 'write'>;
  readonly print: (line: string) => void;
}

export interface NodeSecurityRun {
  /** The table this checkout ships. */
  readonly current: readonly NodeSecurityRow[];
  /** The table's file, rewritten when `write` is set. */
  readonly tablePath: string;
  /** The oldest major teamrig supports: older ones get no row. */
  readonly oldestMajor: number;
  readonly write: boolean;
}

function versionOf(text: string): Version {
  const version = parseVersion(text);
  if (version === undefined) {
    throw new Error(`${JSON.stringify(text)} is no version`);
  }
  return version;
}

/** A time as its UTC day, `YYYY-MM-DD`. */
function dayText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The index's date built again from its numbers; undefined for another form and for a day no calendar has. */
function dayOf(text: string): string | undefined {
  const match = DATE.exec(text);
  const day = match === null ? undefined : dayText(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return day === text ? day : undefined;
}

/**
 * The latest security release of each major from `oldestMajor` on, by major. Prereleases are skipped. A date after
 * `today` throws: no release comes from the future, so such an index is not to be trusted.
 */
export function securityRowsOf(index: unknown, oldestMajor: number, today: string): NodeSecurityRow[] {
  if (!Array.isArray(index)) {
    throw new Error('the release index is no list');
  }
  const latest = new Map<number, NodeSecurityRow>();
  for (const entry of index) {
    const text = isRecord(entry) && entry['security'] === true ? stringField(entry, 'version') : undefined;
    if (!isRecord(entry) || text === undefined || !RELEASE.test(text)) {
      continue;
    }
    const parsed = versionOf(text);
    const version = versionText(parsed);
    const released = dayOf(stringField(entry, 'date') ?? '');
    if (released === undefined) {
      throw new Error(`the release index gives ${version} no date of the form YYYY-MM-DD`);
    }
    if (released > today) {
      throw new Error(`the release index dates ${version} ${released}, after today (${today})`);
    }
    const held = latest.get(parsed.major);
    if (parsed.major >= oldestMajor && (held === undefined || isOlder(versionOf(held.version), parsed))) {
      latest.set(parsed.major, { major: parsed.major, version, released });
    }
  }
  return [...latest.values()].sort((a, b) => a.major - b.major);
}

/**
 * What the index changes in the table, one line per row. A supported row the index lacks or gives a lower version is
 * an index not to be trusted, so it throws: a refresh never takes a warning away from users.
 */
export function rowChanges(current: readonly NodeSecurityRow[], next: readonly NodeSecurityRow[], oldestMajor: number): string[] {
  for (const row of current.filter(({ major }) => major >= oldestMajor)) {
    const found = next.find(({ major }) => major === row.major);
    if (found === undefined || isOlder(versionOf(found.version), versionOf(row.version))) {
      throw new Error(`the release index gives ${found?.version ?? 'nothing'} for Node.js ${row.major}, under the table's ${row.version}`);
    }
  }
  return next.flatMap((row) => {
    const held = current.find(({ major }) => major === row.major);
    return held?.version === row.version && held.released === row.released ? [] : [`Node.js ${row.major}: ${held?.version ?? 'no row'} -> ${row.version} (${row.released})`];
  });
}

/** The table's whole file: its spec holds the file equal to this, so a row edited by hand in another form fails. */
export function tableText(rows: readonly NodeSecurityRow[]): string {
  return `// Written by tools/release/node-security-cli.ts --write from nodejs.org's release index: never edit a row by hand.

/** A Node.js major's latest security release: the version and the day it came out. */
export interface NodeSecurityRow {
  readonly major: number;
  readonly version: string;
  readonly released: string;
}

/**
 * The latest security release of each Node.js major teamrig runs on, as of this teamrig release. It is compiled in, so
 * no user's machine reads the network to learn that its Node.js misses a security fix (T7510).
 */
export const NODE_SECURITY: readonly NodeSecurityRow[] = [
${rows.map((row) => `  { major: ${row.major}, version: '${row.version}', released: '${row.released}' },\n`).join('')}];
`;
}

/** Compares the shipped table with nodejs.org's index: exit 1 when a row is behind, or 0 once `write` rewrote it. */
export async function checkNodeSecurity(ports: NodeSecurityPorts, run: NodeSecurityRun): Promise<number> {
  // The client follows no redirect: one is an answer other than 200, so no other host is ever read.
  const answer = await ports.http.send({ method: 'GET', url: NODE_INDEX_URL });
  if (answer.kind === 'failed' || answer.status !== 200) {
    throw new Error(`${NODE_INDEX_URL} could not be read: ${answer.kind === 'failed' ? answer.reason : `status ${answer.status}`}`);
  }
  const index: unknown = JSON.parse(answer.body);
  const next = securityRowsOf(index, run.oldestMajor, dayText(ports.clock.now()));
  const changes = rowChanges(run.current, next, run.oldestMajor);
  changes.forEach((change) => ports.print(`${run.write ? 'WROTE' : 'BEHIND'} ${change}`));
  if (changes.length === 0) {
    ports.print('OK the Node.js security table is current');
    return EXIT_CLEAN;
  }
  if (!run.write) {
    ports.print('run node tools/release/node-security-cli.ts --write, then land the file by a pull request');
    return EXIT_FINDINGS;
  }
  await ports.files.write(run.tablePath, tableText(next));
  return EXIT_CLEAN;
}
