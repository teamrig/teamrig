import { SecretShapes } from '../core/secret-shapes.ts';
import { isUnsupported } from '../ports/host/index.ts';
import { RECALL_BUILD_LOCK } from '../recall/fts-build.ts';
import { FtsRecallIndex } from '../recall/fts-index.ts';
import { buildLockPath } from '../recall/index-folder.ts';
import type { RecallIndex } from '../recall/recall-index.ts';
import { readSources, type SourceDeps } from '../recall/sources.ts';
import { caseStoreOf } from './case-draft.ts';
import type { Team } from './commands/register-team.ts';
import { fileLockOf } from './file-locks.ts';
import { hostPortsById } from './host.ts';
import { projectFolder } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** The parts of a team its recall index is built from and kept in. */
export type RecallHome = Pick<Team, 'config' | 'paths' | 'register'>;

/**
 * The recall index of `team`, wired to its sources: its case records, its tasks, its skills and what each AI CLI it
 * uses keeps for its project. Opening it reads nothing; who may use it is `recallAccessOf`'s to say, asked first.
 */
export function recallIndexOf(runtime: CliRuntime, team: RecallHome): RecallIndex {
  const { config, paths, register } = team;
  return new FtsRecallIndex({
    files: runtime.files,
    folder: paths.recall,
    sources: async () =>
      readSources({
        files: runtime.files,
        cases: caseStoreOf(runtime, team),
        paths,
        userHome: runtime.userHome,
        project: await projectFolder(runtime, config),
        hosts: hostFoldersOf(runtime, config.hosts),
        history: () => register.history(),
      }),
    secrets: new SecretShapes(config.register.secretPatterns),
    clock: runtime.clock,
    lock: fileLockOf(runtime, buildLockPath(paths.recall), RECALL_BUILD_LOCK),
    newId: () => runtime.newId(),
  });
}

/** Where each of `hosts` keeps its files; one whose folders teamrig does not know has nothing to read there. */
function hostFoldersOf(runtime: CliRuntime, hosts: readonly string[]): SourceDeps['hosts'] {
  return hosts.flatMap((id) => {
    const paths = hostPortsById(runtime, id)?.paths;
    return paths === undefined || isUnsupported(paths) ? [] : [paths];
  });
}
