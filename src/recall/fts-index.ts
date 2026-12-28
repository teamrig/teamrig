import { buildFtsIndex, type FtsBuildDeps } from './fts-build.ts';
import { queryFtsIndex } from './fts-query.ts';
import type { RebuildReport, RecallAnswer, RecallIndex, RecallOptions } from './recall-index.ts';

/** The recall index kept with Node's own SQLite and its FTS5 word index, in files of the team's state folder. */
export class FtsRecallIndex implements RecallIndex {
  private readonly deps: FtsBuildDeps;

  constructor(deps: FtsBuildDeps) {
    this.deps = deps;
  }

  rebuild(): Promise<RebuildReport> {
    return buildFtsIndex(this.deps);
  }

  query(text: string, options: RecallOptions): Promise<RecallAnswer> {
    return queryFtsIndex(this.deps.files, this.deps.folder, text, options);
  }
}
