import { ENV, KIT_NAME, KIT_SECRET_ENTRIES, type Env } from '../core/home.ts';
import { movedFolderSecrets } from './folder-glob.ts';

/**
 * Each secret file and its temporary copy (src/core/files.ts), which holds the same text and is kept as the file is. Two
 * globs name the copy, as a word with a wildcard counts where the glob spells what the word leaves open: one spells the
 * copy's start, the other its end too.
 */
const KIT_SECRET_NAMES: readonly string[] = KIT_SECRET_ENTRIES.flatMap((name) => [name, `${name}.*`, `${name}.[0-9]*.tmp`]);

/**
 * The kit home's secret files as the secret guard's globs: at the kit home's default place, and in the folder
 * `$TEAMRIG_HOME` moves it to. The default place stays named when the home is moved, as a host's own folder does: an
 * earlier run's files may still be there.
 */
export function kitSecretFiles(env: Env, platform: NodeJS.Platform): readonly string[] {
  return [...KIT_SECRET_NAMES.map((name) => `~/.${KIT_NAME}/${name}`), ...movedFolderSecrets(env[ENV.home], KIT_SECRET_NAMES, platform)];
}
