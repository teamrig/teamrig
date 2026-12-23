import type { GhCall, GhResult, GhRunner } from './gh.ts';
import { startFailureText } from './issues.ts';
import { NoAccessError, type RepoAccess, type RepoTokens } from './tokens.ts';

/** One gh run with a repository's token: done with what gh printed, failed before or while gh ran, or exited non-zero with its stderr and the access it ran with. */
export type TokenRun =
  | { readonly kind: 'done'; readonly stdout: string }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'exited'; readonly code: number; readonly stderr: string; readonly access: RepoAccess };

/**
 * Runs `call` with the token saved for `repo`'s owner (T7373, T7083): no token is a failure before gh starts, a stop
 * by a signal a failure naming `what` so the caller looks on GitHub before a rerun, a non-zero exit left to the
 * caller with the access it ran with, since each port words its own fix.
 */
export async function runWithToken(gh: GhRunner, tokens: RepoTokens, repo: string, call: GhCall, what: string): Promise<TokenRun> {
  const access = await tokens.accessFor(repo);
  if (access instanceof NoAccessError) {
    return { kind: 'failed', reason: access.message };
  }
  let result: GhResult;
  try {
    result = await gh.run({ ...call, env: access.env });
  } catch (error) {
    return { kind: 'failed', reason: startFailureText(error) };
  }
  if (result.end.kind === 'signal') {
    return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) on its way to ${what}: look on GitHub before a rerun` };
  }
  return result.end.code === 0 ? { kind: 'done', stdout: result.stdout } : { kind: 'exited', code: result.end.code, stderr: result.stderr, access };
}
