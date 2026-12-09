import { join } from 'node:path';
import { KIT_NAME, resolveKitHome } from '../core/home.ts';
import { KIT_VERSION } from '../core/version.ts';
import { currentVersion, newerVersion } from '../kit/newer-current.ts';
import { appliesTo } from '../plugin-store/installs.ts';
import { pathsIfKnown, pluginIfKept, stepsIfKnown } from './host.ts';
import type { CliRuntime } from './runtime.ts';

type NoteRuntime = Pick<CliRuntime, 'files' | 'env' | 'userHome' | 'cwd' | 'host' | 'platform'>;

/**
 * The versions of teamrig installed for this folder: the one `<kit home>/current` names, and each install of the run's
 * host's plugin list that applies here. A host that keeps no plugin list adds none.
 */
async function installedVersions(runtime: NoteRuntime): Promise<readonly string[]> {
  const kit = await currentVersion(runtime.files, resolveKitHome(runtime.env, runtime.userHome));
  const plugin = pluginIfKept(runtime);
  const pluginsFolder = pathsIfKnown(runtime)?.pluginsFolder(runtime.userHome);
  const text = plugin === undefined || pluginsFolder === undefined ? undefined : await runtime.files.read(join(pluginsFolder, plugin.listFile));
  const installs = text === undefined || plugin === undefined ? [] : (plugin.installs(text) ?? []);
  const hosted = installs.filter((install) => install.plugin === KIT_NAME && appliesTo(install, runtime.cwd)).map((install) => install.version);
  return kit === undefined ? hosted : [kit, ...hosted];
}

/**
 * A note for an unknown command (T5351): a tab keeps the teamrig it started with until its plugins reload, so right
 * after an update a command the new version added reads as unknown. When a newer teamrig than `running` is installed,
 * the note names it and the host's step that loads it; it names no install path, which the install guard refuses in a
 * shell line. Undefined when none is newer, and when the installs cannot be read: the note only adds to the usage
 * error, which must still print.
 */
export async function newerInstallNote(runtime: NoteRuntime, running: string = KIT_VERSION): Promise<string | undefined> {
  let versions: readonly string[];
  try {
    versions = await installedVersions(runtime);
  } catch {
    return undefined;
  }
  const newest = versions.reduce<string | undefined>((best, version) => newerVersion(version, best ?? running) ?? best, undefined);
  if (newest === undefined) {
    return undefined;
  }
  const steps = stepsIfKnown(runtime);
  const reload = steps === undefined ? 'a new session' : steps.reloadPlugins;
  return `NOTE ${KIT_NAME} ${newest} is installed, but this tab still runs ${running}, which may lack the command: ${reload} loads ${newest}.`;
}
