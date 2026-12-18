import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SecretScanner } from '../core/secrets.ts';
import type { AuditReport } from './audit.ts';
import { MEMORY_PLAN_VERSION, WITHHELD, memoryPlan, memoryReportLines, safeText, type ReportContext } from './report.ts';

const ESC = String.fromCharCode(0x1b);
const CR = String.fromCharCode(0x0d);
const CSI_C1 = String.fromCharCode(0x9b);

/** A team pattern, so the spec needs no real secret shape in its source. */
const scanner = new SecretScanner(['hunter-[0-9]+']);

const context: ReportContext = { folder: '/data/p/memory', days: 14, generatedAt: '2030-01-02T03:04:05.000Z', bytesRead: 2048, capped: false };

function reportOf(partial: Partial<AuditReport>): AuditReport {
  return { rows: [], orphanLines: [], index: undefined, files: 3, ...partial };
}

describe('safeText', () => {
  it('writes ESC, CR and a C1 control as visible escapes, so a file name cannot drive the terminal', () => {
    const text = safeText(`a${ESC}[2Jb${CR}c${CSI_C1}d.md`, scanner);
    assert.equal(text, 'a\\x1b[2Jb\\rc\\x9bd.md');
  });

  it('withholds a line that matches a team secret pattern whole', () => {
    assert.equal(safeText('- [Key](hunter-42.md) — the key', scanner), WITHHELD);
  });

  it('keeps plain text as it is', () => {
    assert.equal(safeText('notes.md', scanner), 'notes.md');
  });
});

describe('memoryPlan', () => {
  const report = reportOf({
    rows: [
      { file: 'hunter-7.md', findings: ['stale'], reads: 0, indexLine: '- [K](hunter-7.md)', size: 10, modifiedAt: 1 },
      { file: `x${ESC}y.md`, findings: ['one-off', 'unindexed'], reads: 2, indexLine: undefined, size: 20, modifiedAt: 2 },
    ],
    orphanLines: ['- [Gone](gone.md)', '- [S](hunter-9.md)'],
    index: { chars: 300, budget: 200, charsWithout: 120 },
  });

  it('withholds and escapes in the --json form too, since a plan lands on disk', () => {
    const plan = memoryPlan(report, context, scanner);
    assert.deepEqual(
      plan.rows.map((row) => [row.file, row.indexLine]),
      [
        [WITHHELD, WITHHELD],
        ['x\\x1by.md', undefined],
      ],
    );
    assert.deepEqual(plan.orphanLines, ['- [Gone](gone.md)', WITHHELD]);
    assert.doesNotMatch(JSON.stringify(plan), /hunter/);
  });

  it('carries the version, folder, window, run time and scan reach a prune checks', () => {
    const plan = memoryPlan(report, context, scanner);
    assert.equal(plan.version, MEMORY_PLAN_VERSION);
    assert.equal(plan.folder, '/data/p/memory');
    assert.equal(plan.days, 14);
    assert.equal(plan.generatedAt, '2030-01-02T03:04:05.000Z');
    assert.equal(plan.files, 3);
    assert.equal(plan.bytesRead, 2048);
    assert.equal(plan.capped, false);
    assert.deepEqual(plan.rows[1], { file: 'x\\x1by.md', findings: ['one-off', 'unindexed'], reads: 2, indexLine: undefined, size: 20, modifiedAt: 2 });
  });
});

describe('memoryReportLines', () => {
  it('says nothing is flagged on a clean folder, with the bytes read', () => {
    const lines = memoryReportLines(memoryPlan(reportOf({}), context, scanner));
    assert.deepEqual(lines, ['memory: 3 file(s), nothing flagged in the last 14 day(s)', 'transcripts: 2048 bytes read']);
  });

  it('prints each row with its findings explained, the orphan lines and the index against its budget', () => {
    const report = reportOf({
      rows: [{ file: 'steps.md', findings: ['procedure'], reads: 9, indexLine: '- [S](steps.md)', size: 1, modifiedAt: 1 }],
      orphanLines: ['- [Gone](gone.md)'],
      index: { chars: 300, budget: 200, charsWithout: 120 },
    });
    assert.deepEqual(memoryReportLines(memoryPlan(report, context, scanner)), [
      'memory: 3 file(s), 1 flagged in the last 14 day(s)',
      '  steps.md  reads 9  procedure',
      '    procedure: read often with ordered steps: make it a skill',
      '  orphan-line: - [Gone](gone.md)',
      'index: 300 of 200 chars, over budget; 120 without the stale, duplicate, one-off and orphan lines',
      'transcripts: 2048 bytes read',
    ]);
  });

  it('says when the byte cap left reads uncounted, so stale may overcount', () => {
    const lines = memoryReportLines(memoryPlan(reportOf({}), { ...context, capped: true }, scanner));
    assert.equal(lines.at(-1), 'transcripts: 2048 bytes read; capped: older transcript lines went unread, so stale may overcount');
  });

  it('leaves out the over-budget mark when the index fits', () => {
    const report = reportOf({ rows: [], orphanLines: ['- [G](g.md)'], index: { chars: 100, budget: 200, charsWithout: 90 } });
    assert.ok(memoryReportLines(memoryPlan(report, context, scanner)).includes('index: 100 of 200 chars; 90 without the stale, duplicate, one-off and orphan lines'));
  });
});
