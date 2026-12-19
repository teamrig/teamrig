import type { SecretScanner } from '../core/secrets.ts';
import { printable } from '../core/printable.ts';
import type { AuditReport, AuditRow, IndexSize, MemoryFinding } from './audit.ts';

/** What a file name or index line that matches a secret shape prints as, in the text rows and the `--json` alike. */
export const WITHHELD = '[withheld: matches a secret pattern]';

/** The `--json` form's version: a prune plan is this output, so a later change of shape is refused, not misread. */
export const MEMORY_PLAN_VERSION = 1;

/** What the audit read besides the files: the window and the transcript scan's reach. */
export interface ReportContext {
  /** The memory folder audited; a prune refuses a plan written for another one. */
  readonly folder: string;
  readonly days: number;
  /** ISO time of the run; a prune refuses an old plan. */
  readonly generatedAt: string;
  readonly bytesRead: number;
  /** The byte limit stopped the transcript scan, so some reads went uncounted and `stale` may overcount. */
  readonly capped: boolean;
}

export interface ReportRow {
  readonly file: string;
  readonly findings: readonly MemoryFinding[];
  readonly reads: number;
  readonly indexLine: string | undefined;
  readonly size: number;
  readonly modifiedAt: number;
}

/** The audit as `--json` prints it, and as `memory prune --plan` reads it back. */
export interface MemoryPlan {
  readonly version: typeof MEMORY_PLAN_VERSION;
  readonly folder: string;
  readonly days: number;
  readonly generatedAt: string;
  readonly files: number;
  readonly rows: readonly ReportRow[];
  readonly orphanLines: readonly string[];
  readonly index: IndexSize | undefined;
  readonly bytesRead: number;
  readonly capped: boolean;
}

/**
 * A file name or index line made safe to print or store: a secret shape withholds it whole, and every control or
 * format character (an escape sequence a file name can carry) is written as a visible escape. Applied to every form
 * the audit writes, since a `--json` plan lands on disk.
 */
export function safeText(text: string, scanner: SecretScanner): string {
  return scanner.find(text) === undefined ? printable(text) : WITHHELD;
}

function safeRow(row: AuditRow, scanner: SecretScanner): ReportRow {
  return {
    file: safeText(row.file, scanner),
    findings: row.findings,
    reads: row.reads,
    indexLine: row.indexLine === undefined ? undefined : safeText(row.indexLine, scanner),
    size: row.size,
    modifiedAt: row.modifiedAt,
  };
}

/** The audit as its `--json` plan, each file name and index line made safe. */
export function memoryPlan(report: AuditReport, context: ReportContext, scanner: SecretScanner): MemoryPlan {
  return {
    version: MEMORY_PLAN_VERSION,
    folder: context.folder,
    days: context.days,
    generatedAt: context.generatedAt,
    files: report.files,
    rows: report.rows.map((row) => safeRow(row, scanner)),
    orphanLines: report.orphanLines.map((line) => safeText(line, scanner)),
    index: report.index,
    bytesRead: context.bytesRead,
    capped: context.capped,
  };
}

/** What each finding asks of the person, so a row reads without the docs. */
const ADVICE: Readonly<Record<MemoryFinding, string>> = {
  stale: 'not read in the window',
  'duplicates-rule': 'repeats a loaded rule or skill line',
  'one-off': 'about one task, or past its end date',
  procedure: 'read often with ordered steps: make it a skill',
  unindexed: 'no index line links it',
};

/** The audit as text lines: one per flagged file, the orphan index lines, then the index size and the scan's reach. */
export function memoryReportLines(plan: MemoryPlan): string[] {
  const lines: string[] = [];
  if (plan.rows.length === 0 && plan.orphanLines.length === 0) {
    lines.push(`memory: ${plan.files} file(s), nothing flagged in the last ${plan.days} day(s)`);
  } else {
    lines.push(`memory: ${plan.files} file(s), ${plan.rows.length} flagged in the last ${plan.days} day(s)`);
  }
  for (const row of plan.rows) {
    lines.push(`  ${row.file}  reads ${row.reads}  ${row.findings.join(', ')}`);
    for (const finding of row.findings) {
      lines.push(`    ${finding}: ${ADVICE[finding]}`);
    }
  }
  for (const line of plan.orphanLines) {
    lines.push(`  orphan-line: ${line}`);
  }
  if (plan.index !== undefined) {
    const over = plan.index.chars > plan.index.budget ? ', over budget' : '';
    lines.push(`index: ${plan.index.chars} of ${plan.index.budget} chars${over}; ${plan.index.charsWithout} without the stale, duplicate, one-off and orphan lines`);
  }
  const capped = plan.capped ? '; capped: older transcript lines went unread, so stale may overcount' : '';
  lines.push(`transcripts: ${plan.bytesRead} bytes read${capped}`);
  return lines;
}
