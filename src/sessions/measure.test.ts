import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProcessRow } from '../delivery/memory.ts';
import { measureSessions, runningPlaces } from './measure.ts';
import type { SessionRecord } from './record.ts';

const MB = 2 ** 20;
const TEN = Date.parse('2030-01-08T10:00:00.000Z');

const record = (claudePid: number, at: string): SessionRecord => ({ claudePid, hostSession: `claude-${claudePid}`, at });

/**
 * Claude Code 6900 (started 09:00) runs a shell and an MCP server, each with what it committed; 7100 started at
 * 11:00; 8000 runs apart, listed as `ps` lists it.
 */
const ROWS: readonly ProcessRow[] = [
  { pid: 6900, parent: 1, bytes: 500 * MB, startedMs: TEN - 3_600_000, committed: 1100 * MB },
  { pid: 6901, parent: 6900, bytes: 200 * MB, startedMs: TEN, committed: 250 * MB },
  { pid: 6902, parent: 6900, bytes: 100 * MB, startedMs: TEN, committed: 150 * MB },
  { pid: 7100, parent: 1, bytes: 900 * MB, startedMs: TEN + 3_600_000 },
  { pid: 8000, parent: 1, bytes: 300 * MB },
];

describe('measureSessions', () => {
  it('runs a session in its recorded Claude Code, with the MB its tree holds and committed, in record order', () => {
    const records = new Map([
      ['alpha', record(6900, '2030-01-08T10:00:00.000Z')],
      ['bravo', undefined],
      ['lead', record(4242, '2030-01-08T08:00:00.000Z')],
    ]);
    assert.deepEqual(measureSessions(records, ROWS), [
      { id: 'alpha', state: 'running', found: 'record', claudePid: 6900, treeMb: 800, committedMb: 1500 },
      { id: 'bravo', state: 'unrecorded' },
      { id: 'lead', state: 'closed' },
    ]);
  });

  it('closes a session whose process id went to a process started after its record', () => {
    const records = new Map([['alpha', record(7100, '2030-01-08T10:00:00.000Z')]]);
    assert.deepEqual(measureSessions(records, ROWS), [{ id: 'alpha', state: 'closed' }]);
  });

  it('runs a session in a process listed with no start and no commit, as a ps list gives', () => {
    const records = new Map([['alpha', record(8000, '2030-01-08T10:00:00.000Z')]]);
    assert.deepEqual(measureSessions(records, ROWS), [{ id: 'alpha', state: 'running', found: 'record', claudePid: 8000, treeMb: 300, committedMb: undefined }]);
  });

  it('keeps only the running places, in their order', () => {
    const records = new Map([
      ['alpha', record(6900, '2030-01-08T10:00:00.000Z')],
      ['bravo', undefined],
      ['charlie', record(8000, '2030-01-08T10:00:00.000Z')],
    ]);
    assert.deepEqual(
      runningPlaces(measureSessions(records, ROWS)).map((place) => place.id),
      ['alpha', 'charlie'],
    );
  });

  it('gives a tab to the session that recorded it last, whichever order the records come in', () => {
    const older = record(6900, '2030-01-08T10:00:00.000Z');
    const newer = record(6900, '2030-01-08T10:05:00.000Z');
    const running = { state: 'running', found: 'record', claudePid: 6900, treeMb: 800, committedMb: 1500 };
    assert.deepEqual(
      measureSessions(
        new Map([
          ['alpha', older],
          ['bravo', newer],
        ]),
        ROWS,
      ),
      [
        { id: 'alpha', state: 'closed' },
        { id: 'bravo', ...running },
      ],
    );
    assert.deepEqual(
      measureSessions(
        new Map([
          ['bravo', newer],
          ['alpha', older],
        ]),
        ROWS,
      ),
      [
        { id: 'bravo', ...running },
        { id: 'alpha', state: 'closed' },
      ],
    );
  });
});

describe('measureSessions with launched tabs (T7746)', () => {
  it('runs a session in the tab its launcher runs when its record names an ended process, as after a restore whose start hook wrote none', () => {
    const records = new Map([['alpha', record(4242, '2030-01-08T08:00:00.000Z')]]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 7100]])), [{ id: 'alpha', state: 'running', found: 'launcher', claudePid: 7100, treeMb: 900, committedMb: undefined }]);
  });

  it('runs a session with no record yet in the tab its launcher runs', () => {
    const records = new Map([['alpha', undefined]]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 8000]])), [{ id: 'alpha', state: 'running', found: 'launcher', claudePid: 8000, treeMb: 300, committedMb: undefined }]);
  });

  it('keeps the recorded process over the launched one while the recorded one runs', () => {
    const records = new Map([['alpha', record(6900, '2030-01-08T10:00:00.000Z')]]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 8000]])), [{ id: 'alpha', state: 'running', found: 'record', claudePid: 6900, treeMb: 800, committedMb: 1500 }]);
  });

  it('leaves a session closed when its launched process is no longer listed', () => {
    const records = new Map([['alpha', record(4242, '2030-01-08T08:00:00.000Z')]]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 9999]])), [{ id: 'alpha', state: 'closed' }]);
  });

  it('gives no session a launched process another session recorded since it started', () => {
    const records = new Map([
      ['alpha', record(4242, '2030-01-08T08:00:00.000Z')],
      ['bravo', record(6900, '2030-01-08T10:00:00.000Z')],
    ]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 6900]])), [
      { id: 'alpha', state: 'closed' },
      { id: 'bravo', state: 'running', found: 'record', claudePid: 6900, treeMb: 800, committedMb: 1500 },
    ]);
  });

  it("runs a session in its launched process though another session's older record names that process id, given since to it", () => {
    const records = new Map([
      ['alpha', undefined],
      ['bravo', record(7100, '2030-01-08T10:00:00.000Z')],
    ]);
    assert.deepEqual(measureSessions(records, ROWS, new Map([['alpha', 7100]])), [
      { id: 'alpha', state: 'running', found: 'launcher', claudePid: 7100, treeMb: 900, committedMb: undefined },
      { id: 'bravo', state: 'closed' },
    ]);
  });
});
