import { splitFrontmatter } from '../skills/lint.ts';

/**
 * What the audit can say of one memory file. `stale`: no transcript read it in the window. `duplicates-rule`: a line
 * of it says what a loaded rule or skill line already says. `one-off`: it names one task, or every date it runs until
 * is past. `procedure`: read often and holding ordered steps, so a skill would serve it better (rule 13).
 * `unindexed`: no index line links it.
 */
export const MEMORY_FINDINGS = ['stale', 'duplicates-rule', 'one-off', 'procedure', 'unindexed'] as const;
export type MemoryFinding = (typeof MEMORY_FINDINGS)[number];

/** Findings whose file is a candidate to leave the index: what the "index without them" size leaves out. */
const DROPPABLE: ReadonlySet<MemoryFinding> = new Set(['stale', 'duplicates-rule', 'one-off']);

/** Words in one shingle: long enough that a shared shingle is a shared phrase, not common words. */
export const SHINGLE_WORDS = 5;
/** The share of a memory line's shingles a rule or skill line must hold for the memory line to repeat it. */
export const DUPLICATE_SHARE = 0.6;
/** Shingles a memory line needs (8 words) to be weighed at all: a short line shares a phrase by chance. */
export const DUPLICATE_MIN_SHINGLES = 4;
/** Numbered lines a file needs to read as a procedure. */
export const PROCEDURE_MIN_STEPS = 3;

const TASK_REF = /\bT[1-9]\d*\b/g;
/** A date a note holds until: "until 2030-01-02", "expires 2030-01-02", "due 2030-01-02". */
const ENDS_ON = /\b(?:until|till|through|expires?|ends?|due)\s+(\d{4}-\d{2}-\d{2})\b/gi;
const STEP = /^\s*\d+[.)]\s+\S/;
/** A link of an index line: `[title](file.md)`. */
const LINK = /\]\(([^)\s]+\.md)\)/g;
const WORD = /[\p{L}\p{N}]+/gu;

/** One file of the memory folder, the index left out. */
export interface MemoryFile {
  readonly name: string;
  readonly text: string;
  readonly size: number;
  readonly modifiedAt: number;
}

export interface AuditInput {
  readonly files: readonly MemoryFile[];
  /** The index's text; undefined when the folder has none. */
  readonly index: string | undefined;
  /** How many times a transcript read each file in the window, by file name; a file it never read is absent. */
  readonly reads: ReadonlyMap<string, number>;
  /** The rule and skill lines every session already loads. */
  readonly loaded: readonly string[];
  /** The UTC day of the run, `YYYY-MM-DD`. */
  readonly today: string;
  readonly procedureReads: number;
  /** The index's character budget (`contextFiles.maxMemoryIndexChars`). */
  readonly indexBudget: number;
}

export interface AuditRow {
  readonly file: string;
  readonly findings: readonly MemoryFinding[];
  readonly reads: number;
  /** The index line that links the file, when one does. */
  readonly indexLine: string | undefined;
  /** Size and modified time as read, so a later prune can skip a file that changed since. */
  readonly size: number;
  readonly modifiedAt: number;
}

export interface IndexSize {
  readonly chars: number;
  readonly budget: number;
  /** The index's size with the lines of the stale, duplicate and one-off files, and the orphan lines, left out. */
  readonly charsWithout: number;
}

export interface AuditReport {
  /** Each file with at least one finding, in name order. */
  readonly rows: readonly AuditRow[];
  /** Index lines whose link names no file. */
  readonly orphanLines: readonly string[];
  readonly index: IndexSize | undefined;
  /** Files read, with or without a finding. */
  readonly files: number;
}

/** The audit of a memory folder: pure, so every finding is specced on plain text. */
export function auditMemory(input: AuditInput): AuditReport {
  const indexLines = input.index === undefined ? [] : input.index.split('\n');
  const linked = linksOf(indexLines);
  const names = new Set(input.files.map((file) => file.name));
  const loaded = shinglesOfAll(input.loaded);
  const rows = [...input.files]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((file) => rowOf(file, input, loaded, linked.get(file.name)))
    .filter((row) => row.findings.length > 0);
  const orphanLines = [...linked].filter(([name]) => !names.has(name)).map(([, line]) => line);
  const dropped = new Set([...rows.filter((row) => row.findings.some((finding) => DROPPABLE.has(finding))).flatMap((row) => (row.indexLine === undefined ? [] : [row.indexLine])), ...orphanLines]);
  const index =
    input.index === undefined
      ? undefined
      : { chars: input.index.length, budget: input.indexBudget, charsWithout: indexLines.filter((line) => !dropped.has(line)).join('\n').length };
  return { rows, orphanLines, index, files: input.files.length };
}

function rowOf(file: MemoryFile, input: AuditInput, loaded: ReadonlySet<string>, indexLine: string | undefined): AuditRow {
  const reads = input.reads.get(file.name) ?? 0;
  const { body } = splitFrontmatter(file.text);
  const findings: MemoryFinding[] = [];
  if (reads === 0) {
    findings.push('stale');
  }
  if (repeatsLoaded(body, loaded)) {
    findings.push('duplicates-rule');
  }
  if (isOneOff(file.text, input.today)) {
    findings.push('one-off');
  }
  if (reads >= input.procedureReads && body.split('\n').filter((line) => STEP.test(line)).length >= PROCEDURE_MIN_STEPS) {
    findings.push('procedure');
  }
  if (input.index !== undefined && indexLine === undefined) {
    findings.push('unindexed');
  }
  return { file: file.name, findings, reads, indexLine, size: file.size, modifiedAt: file.modifiedAt };
}

/** Each file name an index line links, to the first line that links it. */
function linksOf(lines: readonly string[]): Map<string, string> {
  const links = new Map<string, string>();
  for (const line of lines) {
    for (const match of line.matchAll(LINK)) {
      const target = match[1];
      if (target !== undefined && !links.has(target)) {
        links.set(target, line);
      }
    }
  }
  return links;
}

/** A note about one task, or one every date of which it holds until is past. */
export function isOneOff(text: string, today: string): boolean {
  const tasks = new Set(text.match(TASK_REF) ?? []);
  if (tasks.size === 1) {
    return true;
  }
  const ends = [...text.matchAll(ENDS_ON)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  return ends.length > 0 && ends.every((day) => day < today);
}

/** The text's word shingles: each run of `SHINGLE_WORDS` words, lowercased. */
export function shinglesOf(text: string): string[] {
  const words = text.toLowerCase().match(WORD) ?? [];
  const shingles: string[] = [];
  for (let at = 0; at + SHINGLE_WORDS <= words.length; at += 1) {
    shingles.push(words.slice(at, at + SHINGLE_WORDS).join(' '));
  }
  return shingles;
}

function shinglesOfAll(lines: readonly string[]): Set<string> {
  return new Set(lines.flatMap((line) => shinglesOf(line)));
}

/** Whether a line of `body` has at least `DUPLICATE_SHARE` of its shingles in what is already loaded. */
export function repeatsLoaded(body: string, loaded: ReadonlySet<string>): boolean {
  return body.split('\n').some((line) => {
    const own = shinglesOf(line);
    return own.length >= DUPLICATE_MIN_SHINGLES && own.filter((shingle) => loaded.has(shingle)).length / own.length >= DUPLICATE_SHARE;
  });
}
