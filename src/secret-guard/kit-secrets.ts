import { ENV, KIT_NAME, KIT_SECRET_ENTRIES, type Env } from '../core/home.ts';
import { movedFolderSecrets } from './folder-glob.ts';

/**
 * The kit home's secret files as the secret guard's globs: at the kit home's default place, and in the folder
 * `$TEAMRIG_HOME` moves it to. The default place stays named when the home is moved, as a host's own folder does: an
 * earlier run's files may still be there.
 */
export function kitSecretFiles(env: Env, platform: NodeJS.Platform): readonly string[] {
  return [...KIT_SECRET_ENTRIES.map((name) => `~/.${KIT_NAME}/${name}`), ...movedFolderSecrets(env[ENV.home], KIT_SECRET_ENTRIES, platform)];
}
