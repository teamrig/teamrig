import type { Clock } from '../core/lock.ts';
import { plainLine } from '../core/printable.ts';
import type { SecretShapes } from '../core/secret-shapes.ts';
import { countProblem, screenReads, sourceCounts, type ScreenedReads, type SourceRead } from '../recall/documents.ts';
import type { RebuildReport, RecallAnswer, RecallHit, RecallIndex, RecallOptions } from '../recall/recall-index.ts';
import { newestRecords } from '../recall/superseded.ts';

export interface MemoryRecallDeps {
  readonly sources: () => Promise<readonly SourceRead[]>;
  readonly secrets: SecretShapes;
  readonly clock: Clock;
}

/** Below this part of the question's words a document is no answer. */
const MIN_SCORE = 0.5;

/** The recall index held in memory, for a caller's test: it scores a document by the part of the question's words it holds. */
export class MemoryRecallIndex implements RecallIndex {
  private readonly deps: MemoryRecallDeps;
  private built: (ScreenedReads & { readonly builtAt: number }) | undefined;

  constructor(deps: MemoryRecallDeps) {
    this.deps = deps;
  }

  async rebuild(): Promise<RebuildReport> {
    const screened = screenReads(await this.deps.sources(), this.deps.secrets);
    const sources = sourceCounts(screened.reads, (source) => screened.documents.filter((document) => document.source === source).length);
    const problem = countProblem(sources);
    if (problem !== undefined) {
      return { state: 'kept', why: problem, sources };
    }
    this.built = { ...screened, builtAt: this.deps.clock.now() };
    return { state: 'built', sources, left: 0 };
  }

  async query(text: string, { limit, minScore = MIN_SCORE, kinds }: RecallOptions): Promise<RecallAnswer> {
    if (this.built === undefined) {
      return { state: 'missing' };
    }
    const { documents, records, builtAt } = this.built;
    const newest = newestRecords(records);
    const asked = wordsOf(text);
    const hits = documents.flatMap(({ source, path, title, body, outside, at, size, changedAt, record }): RecallHit[] => {
      const held = wordsOf(`${title} ${body}`);
      const score = asked.size === 0 ? 0 : [...asked].filter((word) => held.has(word)).length / asked.size;
      if (score === 0 || score < minScore || (kinds !== undefined && (record === undefined || !kinds.includes(record.kind)))) {
        return [];
      }
      const lines = [title, ...body.split('\n')].map(plainLine).filter((line) => line !== '');
      const newer = record === undefined ? undefined : newest(record.id);
      const supersededBy = records.find(({ id }) => id === newer)?.path;
      return [{
        path, source, outside, score,
        lines: [lines[0] ?? '', lines[1] ?? ''],
        context: { at, ...(record === undefined ? {} : { model: record.model }) },
        indexed: { size, changedAt },
        ...(supersededBy === undefined ? {} : { supersededBy }),
      }];
    });
    return { state: 'answered', hits: hits.sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit)), builtAt };
  }
}

function wordsOf(text: string): ReadonlySet<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}
