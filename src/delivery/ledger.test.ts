import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles } from '../testing/memory-files.ts';
import { appendDeploy, appendRecord, ledgerLine, LEDGER_MD_HEADER, parseLedger, parseLedgerMd, type DeployRecord, type JobRecord, rangeText, type RefusalRecord } from './ledger.ts';

const PLACES = { ledger: '/team/data/deploys/ledger.jsonl', ledgerMd: '/team/data/deploys/ledger.md' };

function deploy(overrides: Partial<DeployRecord> = {}): DeployRecord {
  return {
    type: 'deploy',
    kind: 'deploy',
    session: 'api',
    repo: 'api',
    range: '1a2b3c4d..5e6f7a8b',
    what: 'Cloud api (deploys on push; not observed here)',
    note: 'pushed',
    startedAt: '2030-01-08T10:00:00.000Z',
    rolledAt: '2030-01-08T10:04:30.000Z',
    ...overrides,
  };
}

describe('ledgerLine', () => {
  it('writes the deploy as one ledger.md line, by the minute it deployed', () => {
    assert.equal(ledgerLine(deploy()), '- 2030-01-08 10:04 | api | api | 1a2b3c4d..5e6f7a8b | Cloud api (deploys on push; not observed here) | deploy | pushed');
  });

  it('keeps every field to its column: a bar or line break becomes a slash', () => {
    assert.equal(ledgerLine(deploy({ what: 'a | b', note: 'line one\r\nline two' })), '- 2030-01-08 10:04 | api | api | 1a2b3c4d..5e6f7a8b | a / b | deploy | line one//line two');
  });
});

describe('appendDeploy', () => {
  it('appends the record to the JSON ledger and its line to ledger.md, starting a missing ledger.md with its header', async () => {
    const files = new MemoryFiles();
    await appendDeploy(files, PLACES, deploy());
    await appendDeploy(files, PLACES, deploy({ note: 'second' }));
    assert.equal(files.get(PLACES.ledger), `${JSON.stringify(deploy())}\n${JSON.stringify(deploy({ note: 'second' }))}\n`);
    assert.equal(files.get(PLACES.ledgerMd), `${LEDGER_MD_HEADER}\n${ledgerLine(deploy())}\n${ledgerLine(deploy({ note: 'second' }))}\n`);
  });

  it('keeps the header an existing ledger.md has', async () => {
    const files = new MemoryFiles({ [PLACES.ledgerMd]: '# Deploy ledger\n' });
    await appendDeploy(files, PLACES, deploy());
    assert.equal(files.get(PLACES.ledgerMd), `# Deploy ledger\n${ledgerLine(deploy())}\n`);
  });
});

describe('rangeText', () => {
  it('names one commit, a range by its ends, and no commits by the fallback', () => {
    assert.equal(rangeText(['1234567890ab'], 'f'), '12345678');
    assert.equal(rangeText(['1111111111', '2222222222', '3333333333'], 'f'), '11111111..33333333');
    assert.equal(rangeText([], 'abcdef0123456'), 'abcdef01');
  });
});

describe('parseLedger', () => {
  const job: JobRecord = { type: 'load', id: 'b425c3c9', session: 'ops', what: 'db trim', targets: 'host', startedAt: '2030-01-08T09:00:00.000Z', endedAt: null };
  const queuedStep = { type: 'heavy', id: 'h1', session: 'dev', what: 'tests', startedAt: '2030-01-08T09:10:00.000Z', endedAt: '2030-01-08T09:12:00.000Z', exitCode: 0 };

  it('reads what appendRecord writes, each type in file order', async () => {
    const files = new MemoryFiles();
    for (const record of [job, deploy(), { ...job, targets: ['api'], endedAt: '2030-01-08T11:00:00.000Z' }]) {
      await appendRecord(files, PLACES.ledger, record);
    }
    await files.append(PLACES.ledger, `${JSON.stringify(queuedStep)}\n`);
    assert.deepEqual(parseLedger((await files.read(PLACES.ledger)) ?? ''), [job, deploy(), { ...job, targets: ['api'], endedAt: '2030-01-08T11:00:00.000Z' }, queuedStep]);
  });

  it('leaves out damaged lines, other types and records with a bad field', () => {
    const bad = [
      '{"type":"heavy"',
      JSON.stringify({ type: 'claim', id: 'c1' }),
      JSON.stringify({ ...queuedStep, startedAt: 'yesterday' }),
      JSON.stringify({ ...queuedStep, exitCode: 'ok' }),
      JSON.stringify({ ...job, targets: 'api' }),
      JSON.stringify({ ...job, endedAt: 5 }),
      JSON.stringify({ ...deploy(), kind: 'revert' }),
      JSON.stringify({ ...deploy(), note: undefined }),
    ];
    assert.deepEqual(parseLedger([...bad, JSON.stringify(queuedStep)].join('\r\n')), [queuedStep]);
  });

  it("reads a queued step's kind, task, priority, kit, wait, sharing and memory, and leaves out only a bad optional field", () => {
    const measured = {
      ...queuedStep,
      kind: 'test',
      task: 'T12',
      priority: 2,
      kit: '0.113.0',
      queuedAt: '2030-01-08T09:01:00.000Z',
      waits: { line: 120_000, memory: 360_000 },
      queueFreeMb: 3200,
      shared: true,
      peakTreeMb: 1800,
      lowFreeMb: 6200,
      startFreeMb: 7400,
      endFreeMb: 900,
      commitMb: 61000,
      commitLimitMb: 64000,
    };
    const damaged = { ...queuedStep, kind: 'tests', task: 'T0', priority: 'p1', kit: 113, queuedAt: 'soon', waits: { lock: -1, memory: 0, idle: 5000 }, queueFreeMb: 'low', shared: 'yes', peakTreeMb: -1, lowFreeMb: 1.5, startFreeMb: '7400', endFreeMb: null, commitMb: -5, commitLimitMb: 2.5 };
    assert.deepEqual(parseLedger([JSON.stringify(measured), JSON.stringify(damaged)].join('\n')), [measured, queuedStep]);
  });

  it("reads the CPU time a queued step's tree used, and leaves out one that is not a whole number of ms (T7734)", () => {
    const lines = [{ ...queuedStep, cpuMs: 412_500 }, { ...queuedStep, cpuMs: -1 }, { ...queuedStep, cpuMs: '9' }, { ...queuedStep, cpuMs: 1.5 }];
    assert.deepEqual(parseLedger(lines.map((line) => JSON.stringify(line)).join('\n')), [{ ...queuedStep, cpuMs: 412_500 }, queuedStep, queuedStep, queuedStep]);
  });

  it('reads the idle CPU a queued step was let in on, and leaves out one that is not a whole percent (T7734)', () => {
    const good = [0, 37, 100].map((startIdleCpuPct) => ({ ...queuedStep, startIdleCpuPct }));
    const bad = [-1, '9', 1.5, 101].map((startIdleCpuPct) => ({ ...queuedStep, startIdleCpuPct }));
    assert.deepEqual(parseLedger([...good, ...bad].map((line) => JSON.stringify(line)).join('\n')), [...good, ...bad.map(() => queuedStep)]);
  });

  it('reads the worker count and the limit of a step fitted to the idle cores, and leaves out one that is not a whole number from 1 (T7734)', () => {
    const fitted = { ...queuedStep, cpuWorkers: 2, maxRunMinutes: 135 };
    const bad = [0, -1, '2', 1.5].map((value) => ({ ...queuedStep, cpuWorkers: value, maxRunMinutes: value }));
    assert.deepEqual(parseLedger([fitted, ...bad].map((line) => JSON.stringify(line)).join('\n')), [fitted, ...bad.map(() => queuedStep)]);
  });

  it("reads the folder a queued step ran in, its repository's top level, HEAD's commit and dirty flag, and leaves out bad ones (#708)", () => {
    const ranIn = { ...queuedStep, cwd: '/work/app/src', gitTop: '/work/app', head: 'c0ffee12345', dirty: true };
    const outside = { ...queuedStep, cwd: '/tmp/scratch' };
    const damaged = { ...queuedStep, cwd: 7, gitTop: '', head: null, dirty: 'no' };
    assert.deepEqual(parseLedger([ranIn, outside, damaged].map((line) => JSON.stringify(line)).join('\n')), [ranIn, outside, queuedStep]);
  });

  it('reads the detached run a queued step ran in, and leaves out a run id of another shape (T3364)', () => {
    const run = '20261116-172426-62136';
    const lines = [{ ...queuedStep, run }, { ...queuedStep, run: '../log' }, { ...queuedStep, run: 7 }];
    assert.deepEqual(parseLedger(lines.map((line) => JSON.stringify(line)).join('\n')), [{ ...queuedStep, run }, queuedStep, queuedStep]);
  });

  it('reads why a check CI repeats ran here, and leaves out a reason of another shape (T8429)', () => {
    const why = { ...queuedStep, localWhy: { reason: 'ci-failure', text: 'the queue specs, red on CI' } };
    const bad = [{ reason: 'because', text: 'x' }, { reason: 'lead', text: '' }, { reason: 'lead', text: 'x'.repeat(201) }, 'lead: x'].map((localWhy) => ({ ...queuedStep, localWhy }));
    assert.deepEqual(parseLedger([why, ...bad].map((line) => JSON.stringify(line)).join('\n')), [why, ...bad.map(() => queuedStep)]);
  });

  it('keeps a priority only as a whole number beside a good task, as it is that task\'s (T2209)', () => {
    const lines = [{ ...queuedStep, task: 'T12', priority: -1 }, { ...queuedStep, task: 'T12', priority: 1.5 }, { ...queuedStep, priority: 2 }, { ...queuedStep, task: 'T0', priority: 2 }];
    assert.deepEqual(parseLedger(lines.map((line) => JSON.stringify(line)).join('\n')), [{ ...queuedStep, task: 'T12' }, { ...queuedStep, task: 'T12' }, queuedStep, queuedStep]);
  });

  it("keeps a queued step's good waits and leaves out the bad ones", () => {
    const someBad = { ...queuedStep, waits: { lock: 1.5, freeze: 30_000, check: 'long' } };
    assert.deepEqual(parseLedger([JSON.stringify(someBad), JSON.stringify({ ...queuedStep, waits: [5] })].join('\n')), [{ ...queuedStep, waits: { freeze: 30_000 } }, queuedStep]);
  });

  it("reads the targets a deploy of some of its repository's targets names, and leaves out only bad ones", () => {
    const some = deploy({ targets: ['api', 'live'] });
    const damaged = { ...deploy(), targets: 'api' };
    assert.deepEqual(parseLedger([JSON.stringify(some), JSON.stringify(damaged)].join('\n')), [some, deploy()]);
  });
});

describe('parseLedger: refusals', () => {
  const refusal: RefusalRecord = {
    type: 'refusal',
    id: 'r1',
    session: 'dev',
    what: 'tests',
    queuedAt: '2030-01-08T09:00:00.000Z',
    endedAt: '2030-01-08T09:30:00.000Z',
    outcome: 'timedOut',
    reason: 'host lock still held by beta',
    lastWait: { cause: 'lock', text: 'the host lock: beta' },
  };

  it('reads what appendRecord writes, and keeps its good optional fields, leaving out only a bad one (T2209)', async () => {
    const files = new MemoryFiles();
    const measured: RefusalRecord = { ...refusal, kind: 'build', task: 'T12', priority: 1, kit: '0.309.0', waits: { lock: 1_200_000, memory: 600_000 }, queueFreeMb: 3100, endFreeMb: 2500 };
    await appendRecord(files, PLACES.ledger, measured);
    await files.append(PLACES.ledger, `${JSON.stringify({ ...refusal, kind: 5, task: 'merge', priority: 1, kit: 309, waits: { lock: -1 }, queueFreeMb: 'low', endFreeMb: 1.5 })}\n`);
    assert.deepEqual(parseLedger((await files.read(PLACES.ledger)) ?? ''), [measured, refusal]);
  });

  it('reads the detached run a refused step waited in (T3364)', () => {
    const run = '20261116-172426-62136';
    assert.deepEqual(parseLedger([{ ...refusal, run }, { ...refusal, run: 'r' }].map((record) => JSON.stringify(record)).join('\n')), [{ ...refusal, run }, refusal]);
  });

  it('reads the reason a refused step gave for running here (T8429)', () => {
    const why = { ...refusal, localWhy: { reason: 'lead', text: 'asked for it' } };
    assert.deepEqual(parseLedger(JSON.stringify(why)), [why]);
  });

  it('leaves out a refusal with an unknown outcome, a bad last wait or a missing field (T2209)', () => {
    const bad = [
      { ...refusal, outcome: 'cutoff' },
      { ...refusal, lastWait: { cause: 'idle', text: 'idle' } },
      { ...refusal, lastWait: { cause: 'lock' } },
      { ...refusal, lastWait: 'lock' },
      { ...refusal, reason: 5 },
      { ...refusal, endedAt: 'later' },
      { ...refusal, what: undefined },
    ];
    assert.deepEqual(parseLedger([...bad, refusal].map((record) => JSON.stringify(record)).join('\n')), [refusal]);
  });

  it('reads a refusal with no last wait, a step refused before it waited (T4265)', () => {
    const { lastWait, ...unwaited } = refusal;
    assert.deepEqual([lastWait !== undefined, parseLedger(JSON.stringify({ ...unwaited, outcome: 'refused' }))], [true, [{ ...unwaited, outcome: 'refused' }]]);
  });
});

describe('parseLedgerMd', () => {
  it('reads the deploys and rollbacks, what ledgerLine writes included, and leaves out the rest', () => {
    const text = [
      LEDGER_MD_HEADER,
      '- 2030-01-08 14:05 | lead | - | - | - | start | ledger started',
      ledgerLine(deploy()),
      '- 2030-01-08 12:00 | ops | pipeline | a..b | fleet | rollback | bad image',
      '- 2030-01-08 12:00 | ops | pipeline | a..b | fleet',
      '- 2030-01-08 25:00 | ops | pipeline | a..b | fleet | deploy | x',
      '- 08/01/2030 12:00 | ops | pipeline | a..b | fleet | deploy | x',
      '  - 2030-01-08 12:00 | ops | pipeline | a..b | fleet | deploy | indented',
    ].join('\n');
    assert.deepEqual(parseLedgerMd(text), [
      { rolledAt: Date.parse('2030-01-08T10:04:00Z'), session: 'api', repo: 'api', kind: 'deploy' },
      { rolledAt: Date.parse('2030-01-08T12:00:00Z'), session: 'ops', repo: 'pipeline', kind: 'rollback' },
    ]);
  });
});
