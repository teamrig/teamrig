import type { CaseKind } from '../cases/record.ts';
import type { SecretShapes } from '../core/secret-shapes.ts';
import type { RecallSourceName, SkippedDocument, SourceCount } from './recall-index.ts';
import type { RecordLink } from './superseded.ts';

/** What only a case record tells of itself. */
export interface RecallRecord extends RecordLink {
  readonly kind: CaseKind;
  /** The model of the session that wrote it. */
  readonly model: string;
}

/** One document as an index takes it in: every text of it that is stored is its path, title, body or record's model. */
export interface RecallDocument {
  readonly source: RecallSourceName;
  /** The file to open, with forward slashes on every OS; for a task, which has none, its id. */
  readonly path: string;
  /** What names it on a hit's first line; empty for a task, whose title is not recalled. */
  readonly title: string;
  readonly body: string;
  readonly outside: boolean;
  /** When it was written or last changed, epoch ms, as a hit shows it. */
  readonly at: number;
  /** The source's size in bytes and its time of change, epoch ms, by which a later update tells what changed. */
  readonly size: number;
  readonly changedAt: number;
  readonly record?: RecallRecord;
}

/** One source, read: `read` counts what it holds, so that a document lost on the way to the index shows. */
export interface SourceRead {
  readonly source: RecallSourceName;
  readonly read: number;
  readonly documents: readonly RecallDocument[];
  readonly skipped: readonly SkippedDocument[];
}

/** A confirmed record's place in the chains of replacements, and the path a replaced one names it by. */
export interface LinkedRecord extends RecordLink {
  readonly path: string;
}

/** What may be stored: the documents free of secrets, and every confirmed record's link. */
export interface ScreenedReads {
  readonly documents: readonly RecallDocument[];
  /** A record left out for a secret still replaces its older ones, so its link, which holds ids alone, is kept. */
  readonly records: readonly LinkedRecord[];
  readonly reads: readonly Omit<SourceRead, 'documents'>[];
}

export const SECRET_SKIP = 'it holds a value that looks like a secret';

/**
 * Holds every text of every document to the secret shapes before an index stores anything of it: one hit leaves the
 * whole document out, counted and named by its path. A path or a reason that holds one itself is told without it.
 */
export function screenReads(sources: readonly SourceRead[], secrets: SecretShapes): ScreenedReads {
  const secret = (text: string): boolean => secrets.hitsIn(text).length > 0;
  const documents: RecallDocument[] = [];
  const records: LinkedRecord[] = [];
  const reads = sources.map(({ source, read, documents: found, skipped }) => {
    const left = [...skipped];
    for (const document of found) {
      const { path, title, body, record } = document;
      if (record !== undefined) {
        records.push({ id: record.id, supersedes: record.supersedes, path: secret(path) ? record.id : path });
      }
      if (secret([path, title, body, record?.model ?? ''].join('\n'))) {
        left.push({ path, why: SECRET_SKIP });
      } else {
        documents.push(document);
      }
    }
    return {
      source,
      read,
      skipped: left.map(({ path, why }) => ({
        path: secret(path) ? `a ${source} whose path looks like it holds a secret` : path,
        why: secret(why) ? 'its problem names a value that looks like a secret' : why,
      })),
    };
  });
  return { documents, records, reads };
}

/** Each source's counts, `indexed` being what the index itself holds of it. */
export function sourceCounts(reads: ScreenedReads['reads'], indexed: (source: RecallSourceName) => number): readonly SourceCount[] {
  return reads.map((read) => ({ ...read, indexed: indexed(read.source) }));
}

/** Why the counts do not add up, or undefined when every document read was either indexed or skipped. */
export function countProblem(counts: readonly SourceCount[]): string | undefined {
  const lost = counts.filter(({ read, indexed, skipped }) => read !== indexed + skipped.length);
  return lost.length === 0
    ? undefined
    : `the counts do not add up: ${lost.map(({ source, read, indexed, skipped }) => `${source} read ${read}, indexed ${indexed}, skipped ${skipped.length}`).join('; ')}`;
}
