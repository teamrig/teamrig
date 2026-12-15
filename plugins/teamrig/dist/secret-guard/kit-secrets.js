import { ENV, KIT_NAME, KIT_SECRET_ENTRIES } from "../core/home.js";
import { movedFolderSecrets } from "./folder-glob.js";
/**
 * The kit home's secret files as the secret guard's globs: at the kit home's default place, and in the folder
 * `$TEAMRIG_HOME` moves it to. The default place stays named when the home is moved, as a host's own folder does: an
 * earlier run's files may still be there.
 */
export function kitSecretFiles(env, platform) {
    return [...KIT_SECRET_ENTRIES.map((name) => `~/.${KIT_NAME}/${name}`), ...movedFolderSecrets(env[ENV.home], KIT_SECRET_ENTRIES, platform)];
}
