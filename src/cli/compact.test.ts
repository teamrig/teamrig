import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { HOOK_LOG_AGE, STATE_LOG_AGE } from '../core/aged-log.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import { MS_PER_DAY } from '../core/time.ts';
import { RETAIN_DAYS } from '../register/compaction.ts';
import { EVENT_VERSION } from '../register/events.ts';
import { layoutPaths } from '../register/layout.ts';
import { CliHarness, CONFIG_PATH, EVENTS_PATH, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { teamDataOf } from '../testing/team-data.ts';
import { USAGE } from './run.ts';
import { EXIT } from './runtime.ts';

const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };
const PATHS = layoutPaths(EVENTS_PATH);

/** T1 done and T2 open, three events in a log never rotated, for a team with `config`. */
async function twoTasks(config: JsonRecord = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  for (const argv of [
    ['add', '--title', 'Old plan', '--description', 'what and why', '--priority', 'p2'],
    ['set', 'T1', '--status', 'done', '--note', 'shipped', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none'],
    ['add', '--title', 'Current plan', '--description', 'what and why', '--priority', 'p1'],
  ]) {
    const result = await kit.run(argv, AS_ALPHA);
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
  }
  return kit;
}

/** The line of task `id`'s move to team web, a minute after the harness clock's start. */
function movedLine(id: string): string {
  return toJsonlLine({ v: EVENT_VERSION, type: 'moved', id, at: '2030-01-08T10:01:00.000Z', by: 'lead', to: 'web' });
}

/** Every file's text but the act log, which keeps a no-op run too, to show a run wrote nothing. */
function contents(kit: CliHarness): Record<string, string | undefined> {
  return Object.fromEntries(teamDataOf(kit.files));
}

/** A snapshot line as a teamrig that did not parse `evidence` wrote it back: T1's status without it; any other line as it was. */
function withoutEvidence(line: string): string {
  const record: unknown = line === '' ? undefined : JSON.parse(line);
  if (!isRecord(record) || record['id'] !== 'T1' || record['type'] !== 'status') {
    return line;
  }
  return JSON.stringify(Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'evidence')));
}

/** The task ids of the rows `list` printed. */
function ids(lines: readonly string[]): string[] {
  return lines.flatMap((line) => /^T\d+(?= )/.exec(line) ?? []);
}

const PLAN = [
  'ARCHIVE events.jsonl (3 event(s), 621 B) as archive/events-000001.jsonl',
  'SNAPSHOT snapshot.jsonl: 0 task line(s), 3 event(s), 856 B, covering segments 1-1; folded from the history (3 event(s))',
  'TASKS 2 kept (2 unchanged, 0 changed), 0 retired now, 0 before',
  'HISTORY 2 task(s) from 3 event(s): the working set holds every active one as the history does',
  'TAIL events.jsonl starts again with the rotation marker (67 B)',
];

/** The aged logs with nothing to archive; the act log keeps a record of each command the test ran before. */
function noAged(acts: number): string[] {
  return [
    'AGED inbox-shown: no line older than 7 days, 0 kept',
    'AGED bind-hints: no line older than 7 days, 0 kept',
    'AGED prompt-answers: no line older than 7 days, 0 kept',
    'AGED hand-trace: no line older than 7 days, 0 kept',
    `AGED acts: no line older than 30 days, ${acts} kept`,
    'AGED wakes: no line older than 14 days, 0 kept',
    'AGED idle-pass: no line older than 14 days, 0 kept',
  ];
}
/** The commands `twoTasks` runs, each with its act record. */
const SETUP_ACTS = 3;
const WAKES_PATH = join(TEAM_HOME, 'state', 'wakes.jsonl');
const IDLE_PASS_PATH = join(TEAM_HOME, 'state', 'idle-pass.jsonl');
const ACTS_PATH = join(TEAM_HOME, 'state', 'acts.jsonl');
const SHOWN_PATH = join(TEAM_HOME, 'state', 'inbox-shown.jsonl');
const HINTS_PATH = join(TEAM_HOME, 'state', 'bind-hints.jsonl');
const ANSWERS_PATH = join(TEAM_HOME, 'state', 'prompt-answers.jsonl');
/** The folder the harness clock's first compact keeps its copies in. */
const BACKUP = join(TEAM_HOME, 'backups', 'compact-20300108T100000Z');
const TRACE_PATH = join(TEAM_HOME, 'state', 'hand-trace.jsonl');

describe('teamrig compact', () => {
  it('prints what it would write on a dry run, and writes nothing', async () => {
    const kit = await twoTasks();
    const before = contents(kit);
    const dry = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual([dry.code, dry.stdout, dry.stderr], [EXIT.ok, [...PLAN, ...noAged(SETUP_ACTS), 'DRY RUN: nothing was written; teamrig compact writes the above'], []]);
    assert.deepEqual(contents(kit), before);
  });

  it('archives the log whole and reads on from the snapshot; run again with nothing new, it writes nothing', async () => {
    const kit = await twoTasks();
    const log = kit.files.get(EVENTS_PATH);
    const done = await kit.run(['compact'], AS_ALPHA);
    assert.deepEqual(
      [done.code, done.stdout, done.stderr],
      [EXIT.ok, [...PLAN, ...noAged(SETUP_ACTS), `BACKUP 1 file(s) as they were before this run: ${BACKUP}`, 'DONE the tail is archived as archive/events-000001.jsonl; reads start from the new snapshot'], []],
    );
    assert.equal(kit.files.get(PATHS.segment(1)), log);
    assert.deepEqual(ids((await kit.run(['list'], AS_ALPHA)).stdout), ['T2']);
    const after = contents(kit);
    const again = await kit.run(['compact'], AS_ALPHA);
    assert.deepEqual([again.code, again.stdout.at(-1)], [EXIT.ok, 'NOTHING TO DO: no event since the last rotation, no task to retire and no aged log record past its keep window; nothing was written']);
    assert.deepEqual(contents(kit), after);
  });

  it('retires a task finished over the retain days, which show and list --status done still find', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    kit.clock.advance((RETAIN_DAYS + 1) * MS_PER_DAY);
    const done = await kit.run(['compact'], AS_ALPHA);
    assert.equal(done.stdout[2], 'TASKS 1 kept (1 unchanged, 0 changed), 1 retired now, 0 before');
    assert.equal(done.stdout.at(-1), 'DONE the tail is archived as archive/events-000002.jsonl; reads start from the new snapshot');
    assert.deepEqual(ids((await kit.run(['list'], AS_ALPHA)).stdout), ['T2']);
    assert.deepEqual(ids((await kit.run(['list', '--status', 'all'], AS_ALPHA)).stdout), ['T1', 'T2']);
    assert.deepEqual(ids((await kit.run(['list', '--status', 'done'], AS_ALPHA)).stdout), ['T1']);
    assert.match((await kit.run(['show', 'T1'], AS_ALPHA)).stdout.join('\n'), /Old plan/);
  });

  it('counts tasks that moved to another team as retired on both sides of its history check (#3326)', async () => {
    const kit = await twoTasks();
    for (const title of ['Web plan', 'Web fix']) {
      assert.equal((await kit.run(['add', '--title', title, '--description', 'what and why', '--priority', 'p2'], AS_ALPHA)).code, EXIT.ok);
    }
    await kit.files.append(EVENTS_PATH, movedLine('T3') + movedLine('T4'));
    kit.clock.advance((RETAIN_DAYS + 1) * MS_PER_DAY);
    const first = await kit.run(['compact'], AS_ALPHA);
    assert.deepEqual([first.code, first.stdout[2], first.stderr], [EXIT.ok, 'TASKS 1 kept (1 unchanged, 0 changed), 3 retired now, 0 before', []]);
    assert.equal((await kit.run(['add', '--title', 'Next plan', '--description', 'what and why', '--priority', 'p2'], AS_ALPHA)).code, EXIT.ok);
    const dry = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual([dry.code, dry.stdout[2], dry.stderr], [EXIT.ok, 'TASKS 2 kept (2 unchanged, 0 changed), 0 retired now, 3 before', []]);
  });

  it('refuses a working set that still holds a task the history says moved to another team (#3326)', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    const stale = kit.files.get(PATHS.snapshot) ?? '';
    await kit.files.append(EVENTS_PATH, movedLine('T2'));
    kit.clock.advance(MS_PER_DAY);
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.write(PATHS.snapshot, stale.replace('"covered":1', '"covered":2'));
    const refused = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.equal(refused.code, EXIT.failed);
    assert.match(refused.stderr.join('\n'), /T2 moved to web in the history and is still in the working set/);
  });

  it('has a read that skips a damaged snapshot name the snapshot and why, not an unreadable line of the log (#2584)', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.write(PATHS.snapshot, 'torn\n');
    const listed = await kit.run(['list'], AS_ALPHA);
    assert.deepEqual(ids(listed.stdout), ['T2'], 'the history still folds');
    assert.deepEqual(listed.stderr, [
      `WARN ${PATHS.snapshot}: not used, so every read folds the whole history; the next archive writes a new one (teamrig compact): its first line is no snapshot header`,
    ]);
  });

  it('refuses, with nothing written, when the segment it would write holds something else', async () => {
    const kit = await twoTasks();
    await kit.files.write(PATHS.segment(1), 'by hand\n');
    const before = contents(kit);
    const refused = await kit.run(['compact'], AS_ALPHA);
    assert.equal(refused.code, EXIT.failed);
    assert.deepEqual(refused.stderr, [
      `FAILED the rotation is refused, nothing was written: ${PATHS.segment(1)} is there and is not the start of the tail: move it aside by hand, then rotate again`,
    ]);
    assert.equal(refused.stdout[0], 'ARCHIVE events.jsonl (3 event(s), 621 B) as archive/events-000001.jsonl, replacing what a stopped rotation left there');
    assert.deepEqual(contents(kit), before);
  });

  it('rebuilds a snapshot that lost fields from the history with --from-history, where a plain run refuses it and points there', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.write(PATHS.snapshot, (kit.files.get(PATHS.snapshot) ?? '').split('\n').map(withoutEvidence).join('\n'));
    const difference = 'T1 folds otherwise in the working set than in the history';
    const refused = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual(
      [refused.code, refused.stdout.at(-1), refused.stderr],
      [
        EXIT.failed,
        'HINT the archive holds the whole history: teamrig compact --from-history --dry-run shows a snapshot rebuilt from it',
        [`FAILED the rotation is refused, nothing was written: ${difference}`],
      ],
    );
    const before = contents(kit);
    const dry = await kit.run(['compact', '--from-history', '--dry-run'], AS_ALPHA);
    assert.equal(dry.code, EXIT.ok, dry.stderr.join('\n'));
    assert.deepEqual(dry.stdout.slice(2, 4), [
      'REBUILD from the history in place of the old snapshot: 1 line(s) read again from the archive, 1 difference(s) from the old working set repaired',
      `REPAIR ${difference}`,
    ]);
    assert.deepEqual(contents(kit), before);
    assert.equal((await kit.run(['compact', '--from-history'], AS_ALPHA)).code, EXIT.ok);
    const plain = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual([plain.code, plain.stderr], [EXIT.ok, []]);
  });

  it('keeps the tail and snapshot it replaces in a dated backups folder, and --from-history does too (T6072)', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    assert.equal((await kit.run(['add', '--title', 'Next plan', '--description', 'what and why', '--priority', 'p2'], AS_ALPHA)).code, EXIT.ok);
    const [tail, snapshot] = [kit.files.get(EVENTS_PATH), kit.files.get(PATHS.snapshot)];
    kit.clock.advance(60_000);
    const done = await kit.run(['compact', '--from-history'], AS_ALPHA);
    const folder = join(TEAM_HOME, 'backups', 'compact-20300108T100100Z');
    assert.deepEqual([done.code, done.stdout.at(-2)], [EXIT.ok, `BACKUP 2 file(s) as they were before this run: ${folder}`]);
    assert.deepEqual([kit.files.get(join(folder, 'events.jsonl')), kit.files.get(join(folder, 'snapshot.jsonl'))], [tail, snapshot]);
    assert.notEqual(kit.files.get(PATHS.snapshot), snapshot, 'the run replaced the snapshot it kept');
  });

  it('refuses, with nothing written, when the copy of a file it would replace fails (T6072)', async () => {
    const kit = await twoTasks();
    const files = new FaultyFiles(kit.files).fail('createExclusive', join(BACKUP, 'events.jsonl'), systemError('ENOSPC'));
    const before = contents(kit);
    const refused = await kit.run(['compact'], { ...AS_ALPHA, files });
    assert.equal(refused.code, EXIT.failed);
    assert.deepEqual(refused.stderr, [`FAILED the copy of ${EVENTS_PATH} could not be kept, so nothing was written: Error: ENOSPC: simulated`]);
    assert.deepEqual(contents(kit), before);
  });

  it('names the retain days its help gives', () => {
    assert.ok(USAGE.includes(`finished tasks over ${RETAIN_DAYS} days old leave the working set`));
    assert.ok(USAGE.includes(`prompt-answer records over ${HOOK_LOG_AGE.keepDays} days old, wake and idle-pass records over ${STATE_LOG_AGE.keepDays} days old`));
    assert.ok(USAGE.includes(`act records\n      over ${ACT_LOG_AGE.keepDays} days old to the archive`));
  });

  it('archives the wake, idle-pass and act records past their own keep windows (T4689)', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    const record = (at: string): string => toJsonlLine({ v: 1, at, kind: 'note' });
    const wakeOld = record('2029-12-24T09:00:00.000Z');
    const wakeNew = record('2029-12-26T09:00:00.000Z');
    const idleOld = record('2029-12-23T09:00:00.000Z');
    const actOld = record('2029-12-08T09:00:00.000Z');
    const actNew = record('2029-12-10T09:00:00.000Z');
    await kit.files.write(WAKES_PATH, wakeOld + wakeNew);
    await kit.files.write(IDLE_PASS_PATH, idleOld);
    await kit.files.write(ACTS_PATH, actOld + actNew);
    const done = await kit.run(['compact'], AS_ALPHA);
    assert.equal(done.code, EXIT.ok, done.stderr.join('\n'));
    assert.deepEqual(done.stdout.filter((line) => /^AGED (acts|wakes|idle-pass):/.test(line)), [
      'AGED acts: 1 line(s) older than 30 days to archive/acts-20300108.jsonl, 1 kept',
      'AGED wakes: 1 line(s) older than 14 days to archive/wakes-20300108.jsonl, 1 kept',
      'AGED idle-pass: 1 line(s) older than 14 days to archive/idle-pass-20300108.jsonl, 0 kept',
    ]);
    assert.deepEqual([kit.files.get(WAKES_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'wakes-20300108.jsonl'))], [wakeNew, wakeOld]);
    assert.deepEqual([kit.files.get(IDLE_PASS_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'idle-pass-20300108.jsonl'))], ['', idleOld]);
    assert.deepEqual(
      [kit.files.get(ACTS_PATH)?.startsWith(actNew), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'acts-20300108.jsonl'))],
      [true, actOld],
      'the act log keeps its new record, followed by the record of this compact run',
    );
  });

  it("plans, then archives, the hooks' records over a week old when the register has nothing to rotate (T336)", async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    const shownOld = `${JSON.stringify({ v: 1, area: 'alpha', line: 1, at: '2029-12-30T09:00:00.000Z', claudeSession: null, lastLineHash: null })}
`;
    const shownNew = `${JSON.stringify({ v: 1, area: 'alpha', line: 2, at: '2030-01-07T09:00:00.000Z', claudeSession: null, lastLineHash: null })}
`;
    const hintOld = `${JSON.stringify({ v: 1, claudeSession: 'gone', reason: 'untitled', at: '2029-12-31T09:00:00.000Z' })}
`;
    const answerOld = toJsonlLine({ v: 1, at: '2029-12-31T09:00:00.000Z', session: null, claudeSession: null, tool: 'Bash', answer: 'refused', command: 'rm -rf x' });
    await kit.files.write(SHOWN_PATH, shownOld + shownNew);
    await kit.files.write(HINTS_PATH, hintOld);
    await kit.files.write(ANSWERS_PATH, answerOld);
    const traceOld = toJsonlLine({ v: 1, at: '2029-12-30T09:00:00.000Z', session: 'alpha', tab: 'tab-1', hand: 'wake', kind: 'stalled', ms: 61_000 });
    await kit.files.write(TRACE_PATH, traceOld);
    const aged = [
      'AGED inbox-shown: 1 line(s) older than 7 days to archive/inbox-shown-20300108.jsonl, 1 kept',
      'AGED bind-hints: 1 line(s) older than 7 days to archive/bind-hints-20300108.jsonl, 0 kept',
      'AGED prompt-answers: 1 line(s) older than 7 days to archive/prompt-answers-20300108.jsonl, 0 kept',
      'AGED hand-trace: 1 line(s) older than 7 days to archive/hand-trace-20300108.jsonl, 0 kept',
      ...noAged(SETUP_ACTS + 1).slice(4),
    ];
    const before = contents(kit);
    const dry = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual(dry.stdout.slice(-8), [...aged, 'DRY RUN: nothing was written; teamrig compact writes the above']);
    assert.deepEqual(contents(kit), before);

    const done = await kit.run(['compact'], AS_ALPHA);
    assert.deepEqual(
      [done.code, done.stdout.slice(-9)],
      [EXIT.ok, [...aged, `BACKUP 4 file(s) as they were before this run: ${BACKUP}-1`, 'DONE the aged log records past their keep window are archived; the register had nothing to rotate']],
    );
    assert.deepEqual(
      ['inbox-shown.jsonl', 'bind-hints.jsonl', 'prompt-answers.jsonl', 'hand-trace.jsonl'].map((name) => kit.files.get(join(`${BACKUP}-1`, name))),
      [shownOld + shownNew, hintOld, answerOld, traceOld],
      'each hook log is kept as it was before the run trimmed it, beside the earlier run of that second',
    );
    assert.deepEqual(
      [kit.files.get(SHOWN_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'inbox-shown-20300108.jsonl'))],
      [shownNew, shownOld],
    );
    assert.deepEqual([kit.files.get(HINTS_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'bind-hints-20300108.jsonl'))], ['', hintOld]);
    assert.deepEqual([kit.files.get(ANSWERS_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'prompt-answers-20300108.jsonl'))], ['', answerOld]);
    assert.deepEqual([kit.files.get(TRACE_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'hand-trace-20300108.jsonl'))], ['', traceOld]);
  });

  it('archives the shown marks a newer one for the same inbox and Claude Code session supersedes, once the newer one is a day old', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    const mark = (line: number, claudeSession: string | null, at: string) =>
      toJsonlLine({ v: 1, area: 'alpha', line, at, claudeSession, lastLineHash: null });
    const first = mark(1, 's1', '2030-01-06T09:00:00.000Z');
    const second = mark(2, 's1', '2030-01-06T10:00:00.000Z');
    const other = mark(2, 's2', '2030-01-06T10:30:00.000Z');
    const noSession = mark(2, null, '2030-01-06T10:40:00.000Z');
    const third = mark(3, 's1', '2030-01-06T11:00:00.000Z');
    await kit.files.write(SHOWN_PATH, first + second + other + noSession + noSession + third);
    const done = await kit.run(['compact'], AS_ALPHA);
    assert.equal(done.code, EXIT.ok);
    assert.ok(done.stdout.includes('AGED inbox-shown: no line older than 7 days and 2 superseded to archive/inbox-shown-20300108.jsonl, 4 kept'), done.stdout.join('\n'));
    assert.deepEqual(
      [kit.files.get(SHOWN_PATH), kit.files.get(join(TEAM_HOME, 'state', 'archive', 'inbox-shown-20300108.jsonl'))],
      [other + noSession + noSession + third, first + second],
    );
  });
});

/** Status lines on T2 past the size that makes a write rotate the log. */
function longTail(): string {
  const line = (status: string) => toJsonlLine({ v: EVENT_VERSION, type: 'status', id: 'T2', at: '2030-01-08T10:00:00.000Z', by: 'alpha', status, note: 'n', evidence: null, skill: null });
  return Array.from({ length: 4_000 }, (_, index) => line(index % 2 === 0 ? 'in-progress' : 'waiting')).join('');
}

/** How the NOTE and WARN lines of a write name the switch that turns automatic archiving off. */
const TURN_OFF = `turn automatic archiving off with register.autoArchive: false in ${CONFIG_PATH}`;

describe('a write on a long tail', () => {
  it('notes the rotation it ran after the write, and the switch that turns it off', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.append(EVENTS_PATH, longTail());
    const set = await kit.run(['set', 'T2', '--status', 'in-progress'], AS_ALPHA);
    assert.equal(set.code, EXIT.ok);
    assert.deepEqual(set.stderr, [`NOTE the task list's log is archived as segment 2; 0 finished task(s) left the working set (${TURN_OFF})`]);
    assert.ok(kit.files.get(PATHS.segment(2)) !== undefined);
  });

  it('warns when the rotation fails, names the switch, and keeps the write', async () => {
    const kit = await twoTasks();
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.append(EVENTS_PATH, longTail());
    const files = new FaultyFiles(kit.files).fail('createExclusive', PATHS.segment(2), systemError('EACCES'));
    const set = await kit.run(['set', 'T2', '--status', 'in-progress'], { ...AS_ALPHA, files });
    assert.equal(set.code, EXIT.ok);
    assert.deepEqual(set.stderr, [`WARN the write is saved, but archiving the task list's log failed (the next write tries again; ${TURN_OFF}): EACCES: simulated`]);
    assert.equal((await kit.run(['show', 'T2'], AS_ALPHA)).stdout.some((line) => /in-progress/.test(line)), true);
  });

  it('never archives with register.autoArchive false, while compact still archives by hand', async () => {
    const kit = await twoTasks({ ...TEAM, register: { autoArchive: false } });
    assert.equal((await kit.run(['compact'], AS_ALPHA)).code, EXIT.ok);
    await kit.files.append(EVENTS_PATH, longTail());
    const set = await kit.run(['set', 'T2', '--status', 'in-progress'], AS_ALPHA);
    assert.deepEqual([set.code, set.stderr], [EXIT.ok, []]);
    assert.equal(kit.files.get(PATHS.segment(2)), undefined);
    const before = contents(kit);
    const dry = await kit.run(['compact', '--dry-run'], AS_ALPHA);
    assert.deepEqual([dry.code, dry.stdout.at(-1)], [EXIT.ok, 'DRY RUN: nothing was written; teamrig compact writes the above']);
    assert.deepEqual(contents(kit), before);
    const done = await kit.run(['compact'], AS_ALPHA);
    assert.deepEqual([done.code, done.stdout.at(-1)], [EXIT.ok, 'DONE the tail is archived as archive/events-000002.jsonl; reads start from the new snapshot']);
    assert.ok(kit.files.get(PATHS.segment(2)) !== undefined);
  });
});
