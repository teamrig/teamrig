import type { HostMoveFiles, HostMoveFolder, HostPaths } from '../../../plugin-api/index.ts';
import { claudeProjectSlug } from './transcript-layout.ts';

/**
 * The Claude Code files a team's move carries: each project's memory folder, and the team's own skills in the
 * person's skills folder, those whose folder name starts with one of the team's skill prefixes. Claude Code names a
 * project's folder in its home after the project's path, so a moved file naming one is rewritten for the new path.
 */
export function hostMoveFiles(paths: Pick<HostPaths, 'memoryFolder' | 'skills'>): HostMoveFiles {
  return {
    folders: (scope) => {
      const memory = [...scope.projects].flatMap(([project, folder]): HostMoveFolder[] => {
        const memoryFolder = paths.memoryFolder(scope.userHome, folder);
        return memoryFolder === undefined ? [] : [{ kind: 'project-memory', project, folder: memoryFolder, namePrefixes: undefined }];
      });
      const skills: HostMoveFolder[] =
        scope.skillPrefixes.length === 0 ? [] : [{ kind: 'team-skill', project: undefined, folder: paths.skills(scope.userHome), namePrefixes: [...scope.skillPrefixes] }];
      return [...memory, ...skills];
    },
    folderName: claudeProjectSlug,
  };
}
