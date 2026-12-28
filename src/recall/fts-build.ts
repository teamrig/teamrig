import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { Clock, LockHold, LockTimings } from '../core/lock.ts';
import type { SecretShapes } from '../core/secret-shapes.ts';
import { countProblem, screenReads, sourceCounts, type SourceRead } from './documents.ts';
import { writeIndexFile } from './fts-file.ts';
import { IndexFolder } from './index-folder.ts';
import type { RebuildReport, SourceCount } from './recall-index.ts';

/**
 * The build lock's timings (`buildLockPath`). A build refreshes its hold between its steps but not inside one, so the
 * limit is far past the longest step; a lock whose process is gone is taken over at once. A build never waits.
 */
export const RECALL_BUILD_LOCK: LockTimings = { ttlMs: 900_000, pollMs: 50, waitMs: 0 };

export interface FtsBuildDeps {
  readonly files: Files;
  /** The folder of the index files (`TeamPaths.recall`). */
  readonly folder: string;
  readonly sources: () => Promise<readonly SourceRead[]>;
  readonly secrets: SecretShapes;
  readonly clock: Clock;
  /** The `FileLock` at `buildLockPath`, by which a build that runs is told from one that died. */
  readonly lock: { hold(): Promise<LockHold | undefined> };
  /** A new id, unique to each build. */
  newId(): string;
}

const TAKEN_OVER = 'another build took this one over';

/**
 * Builds the index anew into a file of its own and points to it once it is complete and its counts add up. Whatever
 * goes wrong before that is told in the report and leaves the index in use as it was.
 */
export async function buildFtsIndex(deps: FtsBuildDeps): Promise<RebuildReport> {
  let hold: LockHold | undefined;
  try {
    hold = await deps.lock.hold();
  } catch (error) {
    return kept(deps, errorMessage(error));
  }
  if (hold === undefined) {
    return { state: 'busy' };
  }
  try {
    return await buildHeld(deps, hold);
  } finally {
    // A lock that cannot be removed goes stale with this process, and the build is done either way.
    await hold.release().catch(() => undefined);
  }
}

async function buildHeld(deps: FtsBuildDeps, hold: LockHold): Promise<RebuildReport> {
  const { files, folder: path, sources, secrets, clock } = deps;
  const folder = new IndexFolder(files, path);
  const file = folder.fileOf(deps.newId());
  let counts: readonly SourceCount[] = [];
  try {
    await folder.sweep();
    const builtAt = clock.now();
    const screened = screenReads(await sources(), secrets);
    if (!(await hold.refresh())) {
      return kept(deps, TAKEN_OVER);
    }
    await files.makeFolder(path);
    counts = sourceCounts(screened.reads, writeIndexFile(folder.pathOf(file), screened));
    // Asked again right before the pointer moves: a build that took this one over has removed its file.
    const problem = countProblem(counts) ?? ((await hold.refresh()) ? undefined : TAKEN_OVER);
    if (problem !== undefined) {
      await folder.drop(file);
      return kept(deps, problem, counts);
    }
    await folder.point(file, builtAt);
  } catch (error) {
    await folder.drop(file);
    return kept(deps, errorMessage(error), counts);
  }
  return { state: 'built', sources: counts, left: await folder.sweep() };
}

/** The report of a build that changed nothing. An error may quote what it could not read, so it is held to the secret shapes too. */
function kept({ secrets }: FtsBuildDeps, why: string, sources: readonly SourceCount[] = []): RebuildReport {
  return { state: 'kept', why: secrets.hitsIn(why).length > 0 ? 'an error that names a value that looks like a secret' : why, sources };
}
