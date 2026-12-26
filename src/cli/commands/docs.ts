import { DEFAULT_COMMITS } from '../../config/defaults.ts';
import { printable } from '../../core/printable.ts';
import { describeStalePage, sweepDocLinks } from '../../merge/doc-sweep.ts';
import { ORIGIN, type MergeGit } from '../../merge/git.ts';
import type { ParsedArgs } from '../args.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { repoAt, teamAt } from '../team-repos.ts';

/** The commit to read: the one `--base` names, else origin's default branch as of the last fetch, else HEAD. */
function refOf(git: MergeGit, dir: string, base: string | undefined): string {
  const tracked = `${ORIGIN}/${git.defaultBranch(dir, ORIGIN)}`;
  const ref = base ?? (git.sha(dir, tracked) === undefined ? 'HEAD' : tracked);
  if (git.sha(dir, ref) === undefined) {
    throw new RefusedError(`${printable(ref)} names no commit in ${dir}`);
  }
  return ref;
}

/**
 * `docs stale [--repo <name>] [--base <ref>] [--unlinked]`: lists the docs pages whose described code changed after the
 * page last did, the page left longest first (merge/doc-sweep.ts, T4875), and counts the pages that name no code;
 * `--unlinked` lists those too. It reads git alone, fetches nothing and always exits 0 once read: a listed page may
 * still be right. REFUSED when the ref names no commit or git cannot tell.
 */
export async function stale(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await teamAt(runtime);
  const repo = args.flags.get('repo');
  const { mainDir } = repoAt(repo, runtime, team);
  // Without --repo the folder itself is read, so HEAD is that checkout's and not the main one's.
  const dir = repo === undefined ? runtime.cwd : mainDir;
  const ref = refOf(runtime.mergeGit, dir, args.flags.get('base'));
  const testPatterns = (team?.config.commits ?? DEFAULT_COMMITS).testPatterns;
  const sweep = sweepDocLinks({ dir, ref, testPatterns }, runtime.mergeGit);
  if (sweep.kind === 'unread') {
    throw new RefusedError(sweep.reason);
  }
  const say = (line: string): void => runtime.out.stdout(line);
  sweep.stale.flatMap(describeStalePage).forEach((line) => say(`STALE ${line}`));
  const listed = args.switches.has('unlinked');
  if (listed) {
    sweep.unlinked.forEach((page) => say(`UNLINKED ${printable(page)}`));
  }
  const rest = sweep.unlinked.length === 0 ? '' : `; ${sweep.unlinked.length} more page(s) name no code${listed ? '' : ' (--unlinked lists them)'}`;
  say(`${printable(ref)}: ${sweep.stale.length} of ${sweep.linked} linked page(s) describe code that changed after them${rest}`);
  return EXIT.ok;
}
