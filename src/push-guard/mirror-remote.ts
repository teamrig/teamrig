import type { ConfigValue, GitConfigReader } from './invocations.ts';

/**
 * Whether a push with no refspec mirrors by its remote's config (T1938): `remote.<name>.mirror` true makes git run every
 * push to that remote as `--mirror --force` (builtin/push.c `do_push`), so a bare `git push` there updates every ref
 * and deletes each remote branch the repository lacks, protected ones included. With refspecs git refuses the push
 * ("--mirror can't be combined with refspecs"), so only a push with none is read here.
 */
export type MirrorReading = { readonly kind: 'mirror'; readonly remote: string } | { readonly kind: 'plain' } | { readonly kind: 'doubt'; readonly doubt: string };

const PLAIN: MirrorReading = { kind: 'plain' };
const TRUE_WORDS: ReadonlySet<string> = new Set(['true', 'yes', 'on']);
const FALSE_WORDS: ReadonlySet<string> = new Set(['false', 'no', 'off']);

/**
 * A git boolean as `git config --get` prints it; undefined when git's reading of it is not known. An empty answer is
 * undefined: git prints the same empty line for a key with no `=`, which is true, and for `key =`, which is false.
 */
export function gitBoolean(value: string): boolean | undefined {
  const text = value.trim().toLowerCase();
  if (TRUE_WORDS.has(text)) {
    return true;
  }
  if (FALSE_WORDS.has(text)) {
    return false;
  }
  return /^[-+]?\d+$/.test(text) ? Number(text) !== 0 : undefined;
}

/** A remote's name, or why the guard cannot tell it. */
export type RemoteName = { readonly kind: 'name'; readonly name: string } | { readonly kind: 'doubt'; readonly doubt: string };

/** A config value that names a remote, unset when it is not set or empty, or why it cannot be read. */
function nameOf(value: ConfigValue, key: string): RemoteName | { readonly kind: 'unset' } {
  if (value.kind === 'unreadable') {
    return { kind: 'doubt', doubt: `git cannot read ${key} (${value.reason}), which names the remote a bare push goes to` };
  }
  const name = value.kind === 'set' ? value.value.trim() : '';
  return name === '' ? { kind: 'unset' } : { kind: 'name', name };
}

/** The keys that give a remote its address; a remote with neither is not one git can push to. */
const ADDRESS_FIELDS = ['url', 'pushurl'] as const;

/**
 * `origin` as the last pick, only when it has an address: with none, git pushes to a repository's only remote whatever
 * its name (and refuses with several), which the config keys read here cannot name, so it is a doubt.
 */
function originFallback(repo: GitConfigReader, dir: string): RemoteName {
  for (const field of ADDRESS_FIELDS) {
    const key = `remote.origin.${field}`;
    const value = repo.config(dir, key);
    if (value.kind === 'unreadable') {
      return { kind: 'doubt', doubt: `git cannot read ${key} (${value.reason}), which says whether a bare push goes to origin` };
    }
    if (value.kind === 'set' && value.value.trim() !== '') {
      return { kind: 'name', name: 'origin' };
    }
  }
  return { kind: 'doubt', doubt: 'the repository has no origin remote, so git pushes to its only remote, which may mirror' };
}

/**
 * The remote a push with no remote goes to, as git picks it (remote.c `pushremote_for_branch`): the branch's
 * `branch.<branch>.pushRemote`, else `remote.pushDefault`, else the branch's `branch.<branch>.remote`, else `origin`
 * when it has an address. With no branch checked out only `remote.pushDefault` and `origin` apply.
 */
export function pushRemoteOf(repo: GitConfigReader, dir: string, branch: string | undefined): RemoteName {
  const keys = branch === undefined ? ['remote.pushDefault'] : [`branch.${branch}.pushRemote`, 'remote.pushDefault', `branch.${branch}.remote`];
  for (const key of keys) {
    const named = nameOf(repo.config(dir, key), key);
    if (named.kind !== 'unset') {
      return named;
    }
  }
  return originFallback(repo, dir);
}

/**
 * Whether a push with no refspec mirrors: `remote` is the remote the line names, undefined for none, and `branch` the
 * checked-out branch that picks the remote then. A value git may read as true asks in doubt.
 */
export function bareMirror(repo: GitConfigReader, dir: string, remote: string | undefined, branch: string | undefined): MirrorReading {
  const target: RemoteName = remote === undefined ? pushRemoteOf(repo, dir, branch) : { kind: 'name', name: remote };
  if (target.kind === 'doubt') {
    return target;
  }
  const key = `remote.${target.name}.mirror`;
  const value = repo.config(dir, key);
  if (value.kind === 'unset') {
    return PLAIN;
  }
  if (value.kind === 'unreadable') {
    return { kind: 'doubt', doubt: `git cannot read ${key} (${value.reason}), which turns a push there into a forced mirror push` };
  }
  const mirrors = gitBoolean(value.value);
  if (mirrors === undefined) {
    return { kind: 'doubt', doubt: `${key} in the git config may turn a push there into a forced mirror push` };
  }
  return mirrors ? { kind: 'mirror', remote: target.name } : PLAIN;
}
