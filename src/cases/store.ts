import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isTemporaryName } from '../core/files.ts';
import type { JsonRecord } from '../core/guards.ts';
import { NewerDataError } from '../core/jsonl.ts';
import type { Mutex } from '../core/lock.ts';
import { slugOf } from '../worktree/branch-name.ts';
import { CASE_RECORD_FORMAT, formatCaseFile, headerProblems, headerRecord, parseCaseFile, WHY_SECTION, withSection, type CaseHeader, type CaseKind, type CaseRecord, type CaseStatus } from './record.ts';

/** The longest slug in a record's file name, so `ls` of the folder stays readable. */
export const CASE_SLUG_MAX = 48;

/** A record file's name: `C<n>-<slug>.md`, the slug from the title when it was written and never renamed after. */
const CASE_FILE = /^(C[1-9]\d{0,8})(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.md$/;

/** The id a record file's name claims, or undefined for a file that is no record: how a reader names the file to open. */
export function caseFileId(name: string): string | undefined {
  return CASE_FILE.exec(name)?.[1];
}

/** Which records a listing holds; each field left out matches every record. */
export interface CaseFilter {
  readonly kind?: CaseKind;
  readonly status?: CaseStatus;
  readonly area?: string;
  readonly task?: string;
}

/** A file in the folder that a listing left out, and why, so a broken record is seen rather than lost. */
export interface SkippedCase {
  readonly file: string;
  readonly why: string;
}

export interface CaseListing {
  /** The matching records' headers, by id number. */
  readonly headers: readonly CaseHeader[];
  readonly skipped: readonly SkippedCase[];
}

/** A new record before it has an id: every header field but the id and the status, which is `draft`. */
export interface CaseDraft {
  readonly header: Omit<CaseHeader, 'id' | 'status'>;
  readonly body: string;
}

/**
 * What an update changes: `confirm` turns a draft into a confirmed record with the owning session's why in its
 * `## Why` section (only confirmed records are recalled); `drop` turns a draft down, with why not in that section, and
 * keeps the file, so the store stays append-only and what was proposed stays readable (#2931); `result` sets a change
 * record's measured result (#2590).
 */
export type CasePatch = { readonly confirm: { readonly why: string } } | { readonly drop: { readonly why: string } } | { readonly result: JsonRecord };

/** The port a session's commands, the recall index and the hooks reach the records by (#2539 condition 2). */
export interface CaseStore {
  list(filter?: CaseFilter): Promise<CaseListing>;
  read(id: string): Promise<CaseRecord | undefined>;
  /** Writes a draft under the next free id and gives that id. */
  add(draft: CaseDraft): Promise<string>;
  update(id: string, patch: CasePatch): Promise<CaseRecord>;
}

/** A store call refused: a bad header, an unknown id, a confirmed record confirmed again. */
export class CaseStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaseStoreError';
  }
}

function idNumber(id: string): number {
  return Number(id.slice(1));
}

function matches(header: CaseHeader, filter: CaseFilter): boolean {
  return (
    (filter.kind === undefined || header.kind === filter.kind) &&
    (filter.status === undefined || header.status === filter.status) &&
    (filter.area === undefined || header.areas.includes(filter.area)) &&
    (filter.task === undefined || header.tasks.includes(filter.task))
  );
}

/** The record files of a folder by their id, each id with every file that claims it. */
interface Named {
  readonly byId: ReadonlyMap<string, readonly string[]>;
  readonly others: readonly string[];
}

/**
 * The records of one team, one Markdown file each in `folder` (`TeamPaths.cases`). Ids and writes go under `mutex`,
 * the team's file lock, so two sessions adding at once never take one id; reads take no lock, as every write is
 * atomic.
 */
export class FileCaseStore implements CaseStore {
  private readonly files: Files;
  private readonly folder: string;
  private readonly mutex: Mutex;

  constructor(files: Files, folder: string, mutex: Mutex) {
    this.files = files;
    this.folder = folder;
    this.mutex = mutex;
  }

  private async named(): Promise<Named> {
    const byId = new Map<string, string[]>();
    const others: string[] = [];
    for (const name of (await this.files.list(this.folder)).sort()) {
      if (isTemporaryName(name)) {
        continue;
      }
      const id = caseFileId(name);
      if (id === undefined) {
        others.push(name);
      } else {
        byId.set(id, [...(byId.get(id) ?? []), name]);
      }
    }
    return { byId, others };
  }

  async list(filter: CaseFilter = {}): Promise<CaseListing> {
    const { byId, others } = await this.named();
    const headers: CaseHeader[] = [];
    const skipped: SkippedCase[] = others.filter((name) => name.endsWith('.md')).map((file) => ({ file, why: 'its name is not C<n>-<slug>.md' }));
    for (const [id, names] of byId) {
      if (names.length > 1) {
        skipped.push(...names.map((file) => ({ file, why: `${names.length} files hold ${id}` })));
        continue;
      }
      const file = names[0] ?? '';
      const read = parseCaseFile((await this.files.read(join(this.folder, file))) ?? '');
      if (read.state === 'newer') {
        skipped.push({ file, why: `a newer teamrig wrote it (format ${read.version})` });
      } else if (read.state === 'unreadable') {
        skipped.push({ file, why: read.problems.join('; ') });
      } else if (read.record.header.id !== id) {
        skipped.push({ file, why: `its header holds ${read.record.header.id}` });
      } else if (matches(read.record.header, filter)) {
        headers.push(read.record.header);
      }
    }
    headers.sort((a, b) => idNumber(a.id) - idNumber(b.id));
    return { headers, skipped };
  }

  async read(id: string): Promise<CaseRecord | undefined> {
    const names = (await this.named()).byId.get(id);
    if (names?.length !== 1 || names[0] === undefined) {
      return undefined;
    }
    const read = parseCaseFile((await this.files.read(join(this.folder, names[0]))) ?? '');
    return read.state === 'read' && read.record.header.id === id ? read.record : undefined;
  }

  async add(draft: CaseDraft): Promise<string> {
    return this.mutex.run(async () => {
      const { byId } = await this.named();
      // Every id a file names counts, a broken or newer one too, so an id is never given twice.
      const id = `C${Math.max(0, ...[...byId.keys()].map(idNumber)) + 1}`;
      // toISOString throws on a time that is not finite, before headerProblems could name it.
      if (!Number.isFinite(draft.header.at)) {
        throw new CaseStoreError('at is not a time');
      }
      const header: CaseHeader = { ...draft.header, id, status: 'draft' };
      const problems = headerProblems(headerRecord(header));
      if (problems.length > 0) {
        throw new CaseStoreError(`the record is not written: ${problems.join('; ')}`);
      }
      await this.files.makeFolder(this.folder);
      const file = `${id}-${slugOf(header.title, CASE_SLUG_MAX)}.md`;
      if (!(await this.files.createExclusive(join(this.folder, file), formatCaseFile({ header, body: draft.body })))) {
        throw new CaseStoreError(`${file} is there already`);
      }
      return id;
    });
  }

  async update(id: string, patch: CasePatch): Promise<CaseRecord> {
    return this.mutex.run(async () => {
      const names = (await this.named()).byId.get(id) ?? [];
      const file = names[0];
      if (file === undefined || names.length > 1) {
        throw new CaseStoreError(file === undefined ? `no record ${id}` : `${names.length} files hold ${id}: ${names.join(', ')}`);
      }
      const path = join(this.folder, file);
      const read = parseCaseFile((await this.files.read(path)) ?? '');
      if (read.state === 'newer') {
        throw new NewerDataError(path, read.version, CASE_RECORD_FORMAT);
      }
      if (read.state === 'unreadable') {
        throw new CaseStoreError(`${file} does not read: ${read.problems.join('; ')}`);
      }
      // Writing it back would leave two records claiming the header's id and none claiming this one.
      if (read.record.header.id !== id) {
        throw new CaseStoreError(`${file} holds ${read.record.header.id} in its header, not ${id}`);
      }
      const next = patched(read.record, patch);
      await this.files.write(path, formatCaseFile(next));
      return next;
    });
  }
}

/** The record after `patch`, or why it cannot take it. */
function patched(record: CaseRecord, patch: CasePatch): CaseRecord {
  const { header } = record;
  if ('confirm' in patch || 'drop' in patch) {
    const [why, status, verb] = 'confirm' in patch ? [patch.confirm.why.trim(), 'confirmed', 'confirmed'] as const : [patch.drop.why.trim(), 'dropped', 'dropped'] as const;
    // Only a draft is confirmed or dropped: a confirmed record never goes to dropped, nor a dropped one back.
    if (header.status !== 'draft') {
      throw new CaseStoreError(`${header.id} is ${header.status} already`);
    }
    if (why === '') {
      throw new CaseStoreError(`${header.id} needs a why to be ${verb}`);
    }
    return { header: { ...header, status }, body: withSection(record.body, WHY_SECTION, why) };
  }
  if (header.kind !== 'change' || header.change === undefined) {
    throw new CaseStoreError(`${header.id} is a ${header.kind} record; only a change record takes a result`);
  }
  return { header: { ...header, change: { ...header.change, result: patch.result } }, body: record.body };
}
