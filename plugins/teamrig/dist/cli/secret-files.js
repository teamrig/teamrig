import { kitSecretFiles } from "../secret-guard/kit-secrets.js";
import { hostSecretFilesOf } from "./host.js";
/**
 * Every secret file the secret guard keeps beyond its defaults in this run: the kit home's own (`kitSecretFiles`,
 * T7185) first, then every host's (`hostSecretFilesOf`), each glob once. It lives apart from host.ts so that only the
 * runs that build the guard's rules load the kit's secret list, and a hook that loads host.ts for other reasons
 * stays within its load ceiling (hook-guard-closure.test.ts).
 */
export function secretFilesOf(runtime) {
    const hosts = hostSecretFilesOf(runtime);
    const listed = [...new Set([...kitSecretFiles(runtime.env, runtime.platform), ...hosts.secretFiles()])];
    const named = hosts.namedFiles?.() ?? [];
    return { secretFiles: () => listed, namedFiles: () => named };
}
