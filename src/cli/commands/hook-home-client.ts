import { resolveKitHome } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { clientRootOf } from '../../exec/client-integrity.ts';
import type { HomeClient } from '../../exec/client-launch.ts';
import { KitHomeClient } from '../../kit/home-client.ts';
import type { CliRuntime } from '../runtime.ts';

/** The kit home's launcher as a hook reads it: held to the install the hook runs from and that install's version. */
export function homeClientOf(runtime: CliRuntime): HomeClient {
  return new KitHomeClient({
    files: runtime.files,
    kitHome: resolveKitHome(runtime.env, runtime.userHome),
    install: clientRootOf(runtime.self.script),
    version: KIT_VERSION,
    platform: runtime.platform,
  });
}
