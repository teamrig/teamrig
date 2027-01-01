import { gitBoolean } from '../push-guard/mirror-remote.ts';
import type { PushCommand } from '../push-guard/push.ts';
import { globs, type ShellWord } from '../push-guard/tokenizer.ts';

/**
 * Whether a push may send a remote-tracking ref (`refs/remotes/...`), for the public-text check (#3599 slice 2a). Every
 * push moves those of its own remote, one to a code host too, so a later push on the line that sends one sends what the
 * clone does not hold yet.
 */

/**
 * What the line says: `by config` for a push that names no ref, or `--all`, for which the remote's own config may name them.
 * `remotes` are the names of the remotes the earlier pushes go to: such a name alone stands for that remote's `HEAD`.
 */
export function sendsTracking(push: PushCommand, remotes: ReadonlySet<string>): boolean | 'by config' {
  const { refspecs, sends } = push;
  if (push.help || push.dryRun || push.delete) {
    return false;
  }
  if (push.mirror || sends.unsettledOptions) {
    return true;
  }
  if (push.matching) {
    return false;
  }
  // To a remote set to mirror, `--all` sends every ref, and `--tags` the tags alone.
  if (push.all || refspecs.length === 0) {
    return (push.all || !sends.tags) && push.mapsNamed && (push.configOverride || 'by config');
  }
  // `tag <name>` names a tag, whatever the name looks like.
  const tagged = (index: number): boolean => push.mapsNamed && refspecs[index - 1]?.text === 'tag';
  return refspecs.some((word, index) => !tagged(index) && wordMaySend(word, remotes));
}

/** The same for a push that goes by the config of `remote`, given the values of the keys `remote.*.push` and `remote.*.mirror`. */
export function configSendsTracking(entries: readonly { readonly key: string; readonly value: string | undefined }[], remote: string, remotes: ReadonlySet<string>): boolean {
  return entries.some(({ key, value }) => {
    if (key === `remote.${remote}.mirror`) {
      return value === undefined || (value !== '' && gitBoolean(value) !== false);
    }
    return key === `remote.${remote}.push` && value !== undefined && mayName(sourceOf(value), remotes);
  });
}

function wordMaySend(word: ShellWord, remotes: ReadonlySet<string>): boolean {
  return word.dynamic || globs(word) || mayName(sourceOf(word.text), remotes);
}

/** The source of a refspec, empty for one that sends nothing (`:x`, `^x`). */
function sourceOf(refspec: string): string {
  const body = refspec.replace(/^\+/, '');
  const colon = body.lastIndexOf(':');
  return body.startsWith('^') ? '' : colon === -1 ? body : body.slice(0, colon);
}

/** A name in a folder of refs other than the remote-tracking ones. */
const OTHER_FOLDER = /^(?:refs\/(?!remotes\/)[^*/]+|heads|tags)\//;
/** The upstream or push branch of a branch: `@{u}`, `main@{push}`; a number stands for an earlier value of the branch itself. */
const UPSTREAM = /@\{(?!-?\d)/;
/** The checked-out commit, or one it leads back to. */
const HEAD_COMMIT = /^(?:HEAD|@)(?![\w./-])/;

/** True when `source` may name a remote-tracking ref: a word with a folder in it may be a branch or `remote/branch`. */
function mayName(source: string, remotes: ReadonlySet<string>): boolean {
  if (UPSTREAM.test(source)) {
    return true;
  }
  if (OTHER_FOLDER.test(source) || HEAD_COMMIT.test(source)) {
    return false;
  }
  const [name = ''] = source.split(/[~^]/);
  return name.includes('*') || name.includes('/') || remotes.has(name);
}
