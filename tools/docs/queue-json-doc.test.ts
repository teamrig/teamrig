import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isRecord } from '../../src/core/guards.ts';
import { TimeZone } from '../../src/core/zone.ts';
import type { HostShare, LockWaiter } from '../../src/delivery/host-lock.ts';
import { STEP_KINDS } from '../../src/delivery/process-request.ts';
import { QUEUE_VIEW_VERSION, queueView, waitReasonOf } from '../../src/delivery/queue-view.ts';
import { WAIT_CAUSES } from '../../src/delivery/wait-cause.ts';

/**
 * docs/queue-json.md held to `teamrig queue --json`: its wait reasons and step kinds are the code's, and its example
 * has the version and, for a running and a waiting step, exactly the fields the view prints, each named in a table.
 */

const DOC = readFileSync(fileURLToPath(new URL('../../docs/queue-json.md', import.meta.url)), 'utf8');

/** The backticked words of the doc's paragraph or table row that starts with `start`, up to its next blank line or row. */
function namedOn(start: string): string[] {
  const rows = DOC.split(/\r?\n/);
  const first = rows.findIndex((row) => row.startsWith(start));
  assert.notEqual(first, -1, start);
  const end = rows.findIndex((row, index) => index > first && (row === '' || row.startsWith('|')));
  const text = rows.slice(first, end === -1 ? undefined : end).join(' ');
  return [...text.matchAll(/`([a-z-]+)`/g)].map((match) => match[1] ?? '');
}

/** The doc's JSON example, parsed. */
function example(): Record<string, unknown> {
  const block = /```json\r?\n([\s\S]*?)```/.exec(DOC)?.[1] ?? '';
  const value: unknown = JSON.parse(block);
  assert.ok(isRecord(value));
  return value;
}

function firstOf(value: unknown): Record<string, unknown> {
  const first: unknown = Array.isArray(value) ? value[0] : undefined;
  assert.ok(isRecord(first));
  return first;
}

const SHARE: HostShare = { id: 'm1', pid: 1, session: 'alpha', purpose: 'heavy: T7 merge', acquiredAt: '2030-01-08T09:51:00.000Z', expiresAt: '2030-01-08T12:21:00.000Z', reserveMb: 2048 };
const WAITER: LockWaiter = { id: 'w1', pid: 2, session: 'bravo', purpose: 'heavy: npm test', arrivedAt: '2030-01-08T09:55:00.000Z', expiresAt: '2030-01-08T10:55:00.000Z' };

describe('docs/queue-json.md', () => {
  it('names every wait reason the view prints, in kebab case, and every step kind', () => {
    assert.deepEqual(namedOn('`reason` is one of').filter((word) => word !== 'reason'), WAIT_CAUSES.map(waitReasonOf));
    assert.deepEqual(namedOn('| `kind` |').filter((word) => word !== 'kind').sort(), [...STEP_KINDS].sort());
  });

  it("shows the view's version, and a running and a waiting step with exactly the fields the view prints, each in a table", () => {
    const shown = example();
    const view = queueView({ at: 0, lock: { kind: 'free' }, shares: [SHARE], aside: [], line: [{ waiter: WAITER, ahead: [] }], zone: TimeZone.UTC, runs: [], ledger: [], statuses: new Map(), logTails: new Map(), logOf: (run) => run });
    assert.equal(shown['version'], QUEUE_VIEW_VERSION);
    assert.deepEqual(Object.keys(shown).sort(), Object.keys(view).sort());
    for (const list of ['running', 'waiting'] as const) {
      const fields = Object.keys(firstOf(shown[list])).sort();
      assert.deepEqual(fields, Object.keys(firstOf(view[list])).sort(), list);
      assert.deepEqual(fields.filter((field) => !DOC.includes(`| \`${field}\``) && !DOC.includes(`\`${field}\`, `)), [], list);
    }
  });
});
