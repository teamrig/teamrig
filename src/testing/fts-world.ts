import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFiles, type Files } from '../core/files.ts';
import { FileLock } from '../core/lock.ts';
import { SecretShapes } from '../core/secret-shapes.ts';
import { buildLockPath } from '../recall/index-folder.ts';
import { RECALL_BUILD_LOCK, type FtsBuildDeps } from '../recall/fts-build.ts';
import { FakeClock } from './fake-clock.ts';
import { DOCUMENT_AT, readsOf } from './recall-documents.ts';

/** The process a spec's builds run in; any other one is dead unless the spec says so. */
export const BUILD_PID = 100;

const madeFolders: string[] = [];

/** A new folder on the disk, as SQLite opens real files alone; `removeFtsFolders` removes it. */
export function ftsFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-recall-'));
  madeFolders.push(root);
  return join(root, 'recall');
}

/** For a spec's `after`: every folder `ftsFolder` made. */
export function removeFtsFolders(): void {
  for (const folder of madeFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** The disk, as a build reaches it, with no real wait between two tries. */
export function diskFiles(): Files {
  return nodeFiles(new FakeClock().sleep);
}

/**
 * What a build needs, in a new real folder, its builds named `index-<prefix>1.sqlite`, `index-<prefix>2.sqlite` and on.
 * `alive` tells which processes run beside the build's own.
 */
export function ftsWorld(over: Partial<FtsBuildDeps> = {}, prefix = 'b', alive: (pid: number) => boolean = () => false): FtsBuildDeps {
  const files = over.files ?? diskFiles();
  const folder = over.folder ?? ftsFolder();
  const clock = over.clock ?? new FakeClock(DOCUMENT_AT);
  let builds = 0;
  let holds = 0;
  const lock = new FileLock(buildLockPath(folder), RECALL_BUILD_LOCK, {
    files, clock, sleep: new FakeClock().sleep, pid: BUILD_PID, alive: (pid) => pid === BUILD_PID || alive(pid), newId: () => `${prefix}-hold-${(holds += 1)}`,
  });
  return { sources: () => Promise.resolve(readsOf()), secrets: new SecretShapes(), lock, newId: () => `${prefix}${(builds += 1)}`, ...over, files, folder, clock };
}
