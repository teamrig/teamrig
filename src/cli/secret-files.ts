import type { HostSecrets } from '../ports/host/index.ts';
import { kitSecretFiles } from '../secret-guard/kit-secrets.ts';
import { hostSecretFilesOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Every secret file the secret guard keeps beyond its defaults in this run: the kit home's own (`kitSecretFiles`,
 * T7185) first, then every host's (`hostSecretFilesOf`), each glob once. It lives apart from host.ts so that only the
 * runs that build the guard's rules load the kit's secret list, and a hook that loads host.ts for other reasons
 * stays within its load ceiling (hook-guard-closure.test.ts).
 */
export function secretFilesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): HostSecrets {
  const hosts = hostSecretFilesOf(runtime);
  const listed: readonly string[] = [...new Set([...kitSecretFiles(runtime.env, runtime.platform), ...hosts.secretFiles()])];
  const named: readonly string[] = hosts.namedFiles?.() ?? [];
  return { secretFiles: () => listed, namedFiles: () => named };
}
