import type { HostMoveFiles, HostMoveFolder, HostPaths } from '../../../plugin-api/index.ts';

/**
 * Antigravity files a team move carries: team-prefixed skills under `paths.skills(scope.userHome)`. No per-project
 * memory folder exists (`paths.memoryFolder` is undefined), and no folder is named after a project path (`folderName`
 * is omitted).
 */
export function hostMoveFiles(paths: Pick<HostPaths, 'skills'>): HostMoveFiles {
  return {
    folders: (scope): readonly HostMoveFolder[] =>
      scope.skillPrefixes.length === 0
        ? []
        : [{ kind: 'team-skill', project: undefined, folder: paths.skills(scope.userHome), namePrefixes: [...scope.skillPrefixes] }],
  };
}
