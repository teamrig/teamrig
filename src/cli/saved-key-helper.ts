import { gitKeys } from '../composition/git-keys.ts';
import { wireCredentialHelper, type HelperEnd } from '../worktree/credential-helper.ts';
import { helperRequestOf } from './git-helper-request.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Makes `teamrig git-credential` git's helper for the origin of the repository at `mainDir`
 * (worktree/credential-helper.ts), so git there takes the key saved for the origin's owner. Shared by `worktree add`,
 * which wires each repository it makes a worktree in, and `merge`, which wires the one it is about to push.
 */
export async function wireSavedKey(runtime: CliRuntime, mainDir: string): Promise<HelperEnd> {
  const keys = gitKeys(runtime.credentials);
  return await wireCredentialHelper(await helperRequestOf(runtime, mainDir), {
    git: runtime.worktrees.git,
    scopeOf: async (url) => await keys.scopeOf(url, runtime.http),
  });
}

/**
 * What `merge` says of the wiring before its push. A skip or a refusal leaves git's config as it was, which may be
 * teamrig's helper from an earlier wiring, so the line names no login, only why nothing changed. None of these ends
 * stops the merge, since a repository pushed over ssh or to another host has no key to take.
 */
export function savedKeyLine(end: HelperEnd): string {
  switch (end.kind) {
    case 'wired':
      return end.line;
    case 'skipped':
      return `NOTE git's login settings left as they were: ${end.why}`;
    case 'refused':
      return `NOTE git's login settings left as they were, REFUSED: ${end.why}`;
    case 'failed':
      return `WARN the push may not use the saved key: ${end.why}`;
  }
}
