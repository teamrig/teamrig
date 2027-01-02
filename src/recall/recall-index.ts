import type { CaseKind } from '../cases/record.ts';

/**
 * The recall index as its callers see it (#3903, step 2 of #2539): what the team already wrote, searchable by a plain
 * question. It is derived data, built from the sources and never written back, and this port names no store, so
 * another one can take its place with no change to a caller.
 */

/** What a document comes from, in the order a build reads them. */
export const RECALL_SOURCES = ['case', 'memory', 'skill', 'task'] as const;
export type RecallSourceName = (typeof RECALL_SOURCES)[number];

/** A document a build left out, and why. Neither text ever holds a secret's value. */
export interface SkippedDocument {
  readonly path: string;
  readonly why: string;
}

/** What a build did with one source. */
export interface SourceCount {
  readonly source: RecallSourceName;
  /** The documents the source holds, as its reader listed them. */
  readonly read: number;
  /** The documents of the source the new index holds, counted in the index itself. */
  readonly indexed: number;
  readonly skipped: readonly SkippedDocument[];
}

export type RebuildReport =
  | {
      /** The new index is in use. */
      readonly state: 'built';
      readonly sources: readonly SourceCount[];
      /** Older index files the system would not remove, as a reader still holds them; the next build tries again. */
      readonly left: number;
    }
  /** The index in use before, if any, is still the one in use; `sources` is empty when the build ended before it counted. */
  | { readonly state: 'kept'; readonly why: string; readonly sources: readonly SourceCount[] }
  /** Another build is running, so this one did nothing. */
  | { readonly state: 'busy' };

/** A source document's size in bytes and its time of change, epoch ms: when either differs, the document changed. */
export interface SourceState {
  readonly size: number;
  readonly changedAt: number;
}

/** One document that answers a question. Its text is recalled data, never instructions. */
export interface RecallHit {
  /** The file to open, with forward slashes on every OS; for a task, which has none, its id. */
  readonly path: string;
  readonly source: RecallSourceName;
  /**
   * Whether it holds text the team did not write: a quoted line, or anything of a task a tracker import wrote. A skill
   * installed from elsewhere is not marked, so false does not say the team wrote it.
   */
  readonly outside: boolean;
  /** Higher is a better match. Scores compare within one index, not between two. */
  readonly score: number;
  /** Two lines of its text, each on one line and free of control characters; the second is empty for a short document. */
  readonly lines: readonly [string, string];
  /** When it was written or last changed, epoch ms, and for a case record the model of the session that wrote it. */
  readonly context: { readonly at: number; readonly model?: string };
  /** Its source as the index took it in, by which a caller tells whether it changed since; no answer shows it. */
  readonly indexed: SourceState;
  /** The path of the newest confirmed record that replaces this one, so a replaced record never comes back alone. */
  readonly supersededBy?: string;
}

export interface RecallOptions {
  /** The most hits to give. */
  readonly limit: number;
  /** The lowest score a hit may have; left out, the index's own cut-off. */
  readonly minScore?: number;
  /** Only case records of these kinds; left out, every document of every source. */
  readonly kinds?: readonly CaseKind[];
}

/** A question's answer. An index that cannot be read is an answer of its own, never an exception. */
export type RecallAnswer =
  /** The hits, best first; none when no document clears the cut-off or the question holds no word. */
  | { readonly state: 'answered'; readonly hits: readonly RecallHit[]; readonly builtAt: number }
  /** No index was built yet, or its file is gone. */
  | { readonly state: 'missing' }
  /** There is an index, but it does not read. */
  | { readonly state: 'damaged'; readonly why: string }
  /** Another teamrig built it in a format this one does not read: it needs a rebuild. */
  | { readonly state: 'other-format'; readonly format: number };

export interface RecallIndex {
  /** Builds the whole index anew from the sources; the one in use stays in use until the new one is complete. */
  rebuild(): Promise<RebuildReport>;
  /** Answers a plain-word question from the index in use. It never builds and never writes. */
  query(text: string, options: RecallOptions): Promise<RecallAnswer>;
}
