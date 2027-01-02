import { configWrite, type GitInvocation } from './invocations.ts';
import { exposingConfig } from './wire-settings.ts';

/** A git command a line runs whose credentials may reach something other than its remote, and what lets them, as written. */
export interface CredentialExposure {
  readonly dir: string | undefined;
  /** The git command, such as `push`. */
  readonly subcommand: string;
  /** The setting, such as `-c http.sslVerify=false`, `GIT_SSL_NO_VERIFY=1` or `git config credential.helper store`. */
  readonly by: string;
}

/**
 * The git commands that reach a remote, and so may send it the credentials git's helpers give (`credential` hands them
 * to every helper on `approve`). A setting on any other command changes nothing that leaves the machine.
 */
const REMOTE_COMMANDS: ReadonlySet<string> = new Set([
  'push',
  'fetch',
  'pull',
  'clone',
  'ls-remote',
  'remote',
  'submodule',
  'fetch-pack',
  'send-pack',
  'http-fetch',
  'http-push',
  'archive',
  'maintenance',
  'credential',
]);

/** Whether a git command reaches a remote, and so hands it what git's credential helpers give. */
export function reachesRemote(subcommand: string): boolean {
  return REMOTE_COMMANDS.has(subcommand);
}

/**
 * What a `git config` invocation writes that may expose a credential, as written; undefined for any other. A key only
 * known when it runs may name any setting, so it counts, as it does for `-c`.
 */
function exposingWrite(invocation: GitInvocation): string | undefined {
  const write = configWrite(invocation.args);
  if (write?.kind !== 'set' || (!write.key.dynamic && !exposingConfig(write.key.text.toLowerCase(), write.value))) {
    return undefined;
  }
  return `git config ${write.key.text} ${write.value.text}`;
}

/** What lets one invocation's credentials reach something other than its remote, as written; see {@link credentialExposures}. */
function exposureOf(invocation: GitInvocation): string | undefined {
  if (invocation.subcommand === 'config') {
    return exposingWrite(invocation);
  }
  return REMOTE_COMMANDS.has(invocation.subcommand) ? invocation.exposure : undefined;
}

/**
 * The git commands among `invocations` whose credentials may reach something other than the remote they name (T5110):
 * one that reaches a remote under a setting the line makes (see `GitInvocation.exposure`), and a `git config` that
 * writes such a setting, which every later command reads. The user's own config and environment are not read here.
 */
export function credentialExposures(invocations: readonly GitInvocation[]): CredentialExposure[] {
  return invocations.flatMap((invocation) => {
    const by = exposureOf(invocation);
    return by === undefined ? [] : [{ dir: invocation.dir, subcommand: invocation.subcommand, by }];
  });
}
