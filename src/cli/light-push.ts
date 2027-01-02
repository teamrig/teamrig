import { posix, win32 } from 'node:path';
import type { KitConfig } from '../config/types.ts';
import { teamPlace } from '../delivery/places.ts';
import { ORIGIN, type MergeGit } from '../merge/git.ts';
import { reviewPathMatcher } from '../push-guard/review-paths.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { sameRepository } from './ship-role-check.ts';

/** What a `git push` sends, as its words name it. */
export interface PushedWork {
  /** The folder git runs in: the step's own, moved by each `-C`. */
  readonly folder: string;
  readonly remote: string;
  /** What is pushed, as git resolves it: a branch, a commit, or HEAD when the line names none. */
  readonly source: string;
}

/** The push options that change neither which commits are sent nor whether the hook runs. */
const PLAIN_OPTIONS = /^(?:--force-with-lease(?:=.*)?|--force|-f|--set-upstream|-u|--porcelain|--progress|--quiet|-q|--verbose|-v)$/;

/** A remote by its name; a URL or a path names no remote-tracking branch to compare with. */
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * What the push `words` sends, or undefined when they say it in any way but the plain one: `git [-C <dir>]... push`
 * with options of `PLAIN_OPTIONS`, a remote's name and one refspec with a source. A shell line (one word) is not read,
 * nor is `--all`, `--tags` or a deletion, so a push that is not understood is never taken for a light one.
 */
export function pushedWorkOf(words: readonly string[], folder: string, platform: NodeJS.Platform): PushedWork | undefined {
  const [program = '', ...rest] = words;
  if (!/^git(?:\.exe)?$/i.test(program)) {
    return undefined;
  }
  const paths = platform === 'win32' ? win32 : posix;
  let dir = folder;
  let args = rest;
  while (args[0] === '-C') {
    const [, move, ...after] = args;
    if (move === undefined || move === '') {
      return undefined;
    }
    dir = paths.resolve(dir, move);
    args = after;
  }
  const [verb, ...given] = args;
  const named = given.filter((word) => !PLAIN_OPTIONS.test(word));
  const [remote = ORIGIN, refspec = 'HEAD', ...more] = named;
  if (verb !== 'push' || more.length > 0 || named.some((word) => word.startsWith('-')) || !REMOTE_NAME.test(remote)) {
    return undefined;
  }
  const [source = ''] = refspec.replace(/^\+/, '').split(':');
  return source === '' ? undefined : { folder: dir, remote, source };
}

/** The paths `work` changes since it left its remote's default branch; undefined when git cannot tell. */
function pushedPaths(git: MergeGit, { folder, remote, source }: PushedWork): readonly string[] | undefined {
  const base = git.mergeBase(folder, `${remote}/${git.defaultBranch(folder, remote)}`, source);
  return base === undefined ? undefined : git.changedPaths(folder, base, source);
}

/**
 * Whether the step `words` is a push whose pre-push hook runs short checks only (`delivery.repos.<name>.lightPush`,
 * T8511), so it may share the host: its repository has the key, and none of the paths it changes is one of
 * `heavyPaths`. Whatever cannot be read says no, as a heavy hook beside another heavy step timed out (T7115). Git is
 * read only when a repository has the key, so a team without it pays nothing.
 */
export function isLightPush(runtime: Pick<CliRuntime, 'mergeGit' | 'platform'>, kit: Kit, config: KitConfig, words: readonly string[], folder: string): boolean {
  const light = Object.values(config.delivery.repos).flatMap(({ mainCheckout, lightPush }) => (lightPush === undefined ? [] : [{ mainCheckout, heavyPaths: lightPush.heavyPaths }]));
  const work = light.length === 0 ? undefined : pushedWorkOf(words, folder, runtime.platform);
  if (work === undefined) {
    return false;
  }
  const git = runtime.mergeGit;
  const repo = light.find(({ mainCheckout }) => sameRepository(git, work.folder, teamPlace(kit.paths, mainCheckout)));
  const changed = repo === undefined ? undefined : pushedPaths(git, work);
  if (repo === undefined || changed === undefined) {
    return false;
  }
  const heavy = repo.heavyPaths.map(reviewPathMatcher);
  return !changed.some((path) => heavy.some((matches) => matches(path)));
}
