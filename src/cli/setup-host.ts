import { KIT_NAME } from '../core/home.ts';
import { isUnsupported } from '../ports/host/index.ts';
import type { SetupHostOf } from '../setup/backup-manifest.ts';
import type { SetupHost } from '../setup/backup-places.ts';
import { hostIdOf, hostPortsById, pathsOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

type SetupRuntime = Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform' | 'userHome'>;

/** The AI CLI this run works in, its id and its own folder, as a backup of its setup records them; refused where its folders are not known. */
export function runSetupHost(runtime: SetupRuntime): { readonly host: SetupHost; readonly id: string; readonly hostHome: string } {
  const paths = pathsOf(runtime);
  return { host: { paths, userHome: runtime.userHome, platform: runtime.platform }, id: hostIdOf(runtime), hostHome: paths.home(runtime.userHome) };
}

/**
 * A backup's AI CLI by its id among those teamrig ships, for this run's environment, with the reason when its places
 * are not known: a restore writes where the AI CLI the backup was made of reads its files, whichever one the run is in.
 */
export function setupHostOf(runtime: SetupRuntime): SetupHostOf {
  return (id) => {
    const ports = hostPortsById(runtime, id);
    if (ports === undefined) {
      return { kind: 'unknown', why: `${KIT_NAME} ships no AI CLI "${id}"` };
    }
    if (isUnsupported(ports.paths)) {
      return { kind: 'unknown', why: ports.paths.notice };
    }
    return { kind: 'known', host: { paths: ports.paths, userHome: runtime.userHome, platform: runtime.platform } };
  };
}
