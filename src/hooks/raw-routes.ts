import { subcommandOf } from '../package-guard/runners.ts';
import type { LineRuns } from '../package-guard/programs.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { GH_WRITE_ROUTES } from './gh-routes.ts';

/**
 * The raw third-party calls teamrig has a command for (T4639), in one table the exec guard reads and the guide prints
 * (hooks.md: the git rows as a table, the gh rows' commands in its gh write text; raw-routes.test.ts holds both). A call whose teamrig command does exactly what it meant is refused
 * naming that command; one whose command does only part of it passes, with the command named as a hint. Raw gh writes
 * are refused only on the team's repositories (gh-write-refusals.ts), as other repositories keep plain gh.
 */

/** What the guard does with a raw call: refuse it on the team's repositories, refuse it anywhere, or pass it with a hint. */
export type RawRouteKind = 'team-write' | 'write' | 'hint';

export interface RawRoute {
  readonly program: 'gh' | 'git';
  /** The command words after the program, such as `worktree remove`. */
  readonly call: string;
  readonly kind: RawRouteKind;
  /** The teamrig command to run, as the refusal or hint names it. */
  readonly route: string;
}

const WORKTREE_REMOVE =
  '`teamrig worktree remove <path>` unlinks the worktree\'s links (such as a `node_modules` junction) before git removes it, where a plain `git worktree remove` empties the folder a link points to; commit or drop uncommitted changes first, as it refuses them';
const WORKTREE_ADD =
  '`teamrig worktree add <branch> | --task <T id>` makes a new branch\'s worktree from the fetched default branch with the repository\'s setup (such as its `node_modules` link); for a branch that already exists, plain git stays';

const GIT_ROUTES: readonly RawRoute[] = [
  { program: 'git', call: 'worktree remove', kind: 'write', route: WORKTREE_REMOVE },
  { program: 'git', call: 'worktree add', kind: 'hint', route: WORKTREE_ADD },
];

export const RAW_ROUTES: readonly RawRoute[] = [
  ...[...GH_WRITE_ROUTES].map(([call, route]): RawRoute => ({ program: 'gh', call, kind: 'team-write', route })),
  ...GIT_ROUTES,
];

/** The git routes by their command words, as `gitRouteOf` looks them up. */
const GIT_BY_CALL: ReadonlyMap<string, RawRoute> = new Map(GIT_ROUTES.map((route) => [route.call, route]));

/** The route of one git run, from its words after `git`; undefined when the table has none or a word is only known when it runs. */
export function gitRouteOf(args: readonly ShellWord[]): RawRoute | undefined {
  const { name, rest } = subcommandOf(args, GIT_VALUED_OPTIONS);
  const [command] = rest;
  if (name === undefined || command === undefined || command.dynamic) {
    return undefined;
  }
  return GIT_BY_CALL.get(`${name} ${command.text}`);
}

/** The git routes the line's git runs reach, each once, in the order the line runs them. */
function gitRoutesOf(runs: LineRuns): readonly RawRoute[] {
  return [...new Set(runs.programs.filter((run) => run.name === 'git').flatMap((run) => gitRouteOf(run.args) ?? []))];
}

/** Why the guard refuses each raw git call on the line that has a teamrig command doing exactly what it means. */
export function rawGitRefusals(runs: LineRuns): string[] {
  return gitRoutesOf(runs)
    .filter((route) => route.kind === 'write')
    .map((route) => `\`git ${route.call}\` has a teamrig command that does it safely; run it instead: ${route.route}.`);
}

/** The hint for each raw git call on the line whose teamrig command does part of what it may mean. */
export function rawGitHints(runs: LineRuns): string[] {
  return gitRoutesOf(runs)
    .filter((route) => route.kind === 'hint')
    .map((route) => `teamrig: for \`git ${route.call}\`, ${route.route}.`);
}
