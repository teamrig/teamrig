import { resolve } from 'node:path';
import type { KitConfig } from '../config/types.ts';
import { isRecord } from '../core/guards.ts';
import { onLocalDrive } from '../core/local-drive.ts';
import { unseenCounts, withUnseenShown } from '../core/printable.ts';
import { cardDigest, type DigestedCard } from '../register/card-digest.ts';
import { POSTS_FLAG } from '../register/card.ts';
import { MAX_OWNER_POST_HOURS, MAX_OWNER_POSTS, ownerPostsLines, parseOwnerPosts, type OwnerPosts } from '../register/owner-posts.ts';
import { secretRulesOf } from '../secret-guard/rules.ts';
import { UsageError } from './args.ts';
import { sha256Of } from './hand-step-file.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { secretFilesOf } from './secret-files.ts';

/** The parts of the list file, of one of its rows and of a row's account; any other is refused, a typed sha256 too. */
const LIST_PARTS: readonly string[] = ['hours', 'posts'];
const ROW_PARTS: readonly string[] = ['tracker', 'repository', 'kind', 'thread', 'account', 'action', 'file'];
const ACCOUNT_PARTS: readonly string[] = ['id', 'name'];

const BYTE_ORDER_MARK = '\ufeff';

/** What stands before each line of a post's text, so no line of the text reads as one of teamrig's own. */
const TEXT_MARGIN = '  | ';

/** Two slashes of either kind at the start: a share or a device on Windows. */
const SHARE_START = /^[\\/]{2}/;

/** A file's text and the sha256 of the very bytes it was read from. */
interface ReadText {
  readonly text: string;
  readonly sha256: string;
}

/**
 * The file at `path`, read once, so the bytes hashed are the bytes shown. Refused before anything opens it: one off
 * this host's drives, as the read would connect, as the user, to a host the list chose, and one the secret guard keeps.
 * Refused after the read: one that is missing, not plain UTF-8, or blank. A byte-order mark is refused and not dropped,
 * as the hash covers the text as it goes out. A refusal names the file as `what`, never its path or its text, which
 * may be about a private thread (tr-security's C7).
 */
async function readText(runtime: CliRuntime, config: KitConfig, path: string, what: string): Promise<ReadText> {
  if (!onLocalDrive(path, runtime.platform)) {
    throw new RefusedError(`${what} is not on one of this host's drives: copy the file to one and name it there`);
  }
  if (secretRulesOf(config.secretGuard, runtime.userHome, runtime.platform, secretFilesOf(runtime)).paths.listed(path)) {
    throw new RefusedError(`${what} is a file the secret guard keeps (secretGuard.paths): it is never read or posted`);
  }
  const bytes = await bytesAt(runtime, path, what);
  if (bytes === undefined) {
    throw new RefusedError(`${what}: no file is there`);
  }
  const text = utf8Of(bytes);
  if (text === undefined) {
    throw new RefusedError(`${what} is not UTF-8 text`);
  }
  if (text.startsWith(BYTE_ORDER_MARK)) {
    throw new RefusedError(`${what} starts with a byte-order mark: save it as UTF-8 without one`);
  }
  if (text.trim() === '') {
    throw new RefusedError(`${what} is blank`);
  }
  return { text, sha256: sha256Of(bytes) };
}

/**
 * The absolute path of the file `typed` names from the caller's folder. A share's path stays as typed, so readText
 * refuses it on every host: off Windows, resolving it would fold its two slashes into a path of this host.
 */
function pathOf(runtime: CliRuntime, typed: string): string {
  return SHARE_START.test(typed) ? typed : resolve(runtime.cwd, typed);
}

/** The file's bytes; a failed read is refused in this module's words, as the system's error quotes the path. */
async function bytesAt(runtime: CliRuntime, path: string, what: string): Promise<Uint8Array | undefined> {
  try {
    return await runtime.fileBytes.read(path);
  } catch {
    throw new RefusedError(`${what} cannot be read`);
  }
}

/** `bytes` as UTF-8, its byte-order mark kept; undefined when they are not UTF-8. */
function utf8Of(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The list file's JSON; one that does not parse is refused without the parser's message, which quotes the text. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new RefusedError(`the ${POSTS_FLAG} list is not JSON`);
  }
}

/** Refuses `value` when it holds a part besides `parts`, naming those it takes and never the one it was given. */
function refuseOtherParts(value: Readonly<Record<string, unknown>>, parts: readonly string[], what: string): void {
  if (Object.keys(value).some((key) => !parts.includes(key))) {
    throw new RefusedError(`${what} has a part it does not take: it takes ${parts.join(', ')}`);
  }
}

/**
 * The posts `--posts <file>` asks the owner to approve (T8018): the JSON list at `typed`, `{ "hours", "posts": [..] }`,
 * each row's `file` made absolute from the caller's folder and pinned at the sha256 its bytes have now. `hours` left
 * out is the longest an answer holds. The whole list is judged as a register line's is (parseOwnerPosts).
 */
export async function ownerPostsPin(runtime: CliRuntime, config: KitConfig, typed: string): Promise<OwnerPosts> {
  if (typed.trim() === '') {
    throw new UsageError(`${POSTS_FLAG} needs the path of the file that lists the posts`);
  }
  const what = `the ${POSTS_FLAG} list`;
  const list = jsonOf((await readText(runtime, config, pathOf(runtime, typed), what)).text);
  if (!isRecord(list) || !Array.isArray(list['posts'])) {
    throw new RefusedError(`${what} needs posts as a list`);
  }
  refuseOtherParts(list, LIST_PARTS, what);
  const given: readonly unknown[] = list['posts'];
  // Before any text is read: an endless list must not read as many files.
  if (given.length === 0 || given.length > MAX_OWNER_POSTS) {
    throw new RefusedError(`${what} has ${given.length} posts: a card asks for 1 to ${MAX_OWNER_POSTS}`);
  }
  const rows = await Promise.all(given.map((row, index) => pinnedRow(runtime, config, row, `post ${index + 1}`)));
  const posts = parseOwnerPosts({ hours: list['hours'] ?? MAX_OWNER_POST_HOURS, rows });
  if (typeof posts === 'string') {
    throw new RefusedError(`${what}: ${posts}`);
  }
  return posts;
}

/** One row as the register keeps it: its file absolute and its text's sha256 beside it, the rest as it was given. */
async function pinnedRow(runtime: CliRuntime, config: KitConfig, row: unknown, what: string): Promise<Readonly<Record<string, unknown>>> {
  if (!isRecord(row)) {
    throw new RefusedError(`${what} is not an object`);
  }
  refuseOtherParts(row, ROW_PARTS, what);
  const { account, file } = row;
  if (isRecord(account)) {
    refuseOtherParts(account, ACCOUNT_PARTS, `${what}'s account`);
  }
  if (typeof file !== 'string' || file.trim() === '') {
    throw new RefusedError(`${what} needs file: the path of the file that holds its text`);
  }
  const path = pathOf(runtime, file);
  const { sha256 } = await readText(runtime, config, path, `${what}'s text`);
  return { ...row, file: path, sha256 };
}

/**
 * What the owner reads before answering a card that lists `posts` (tr-security's C6): each post's place, account and
 * hash, then its whole text with every character that cannot be seen written as an escape and counted, and last the
 * card's digest, which the answer gives back as `--read`. Refused when a file is gone or no longer has its hash.
 */
export async function ownerPostsShown(runtime: CliRuntime, config: KitConfig, card: DigestedCard, posts: OwnerPosts): Promise<string[]> {
  const texts = await Promise.all(
    posts.rows.map(async (row, index) => {
      const what = `post ${index + 1}'s text`;
      const read = await readText(runtime, config, row.file, what);
      if (read.sha256 !== row.sha256) {
        throw new RefusedError(`${what} changed since the card was written: its file no longer has the sha256 on the card, so the card must be set again with ${POSTS_FLAG}`);
      }
      return read.text;
    }),
  );
  const heads = ownerPostsLines(posts);
  return [
    ...texts.flatMap((text, index) => [...heads.slice(index, index + 1), ...textLines(text)]),
    ...heads.slice(texts.length),
    `card digest: ${cardDigest(card)} (the answer gives it as --read)`,
  ];
}

/** `text` line by line behind the margin, then the characters in it that cannot be seen, by name and count. */
function textLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const counts = new Map<string, number>();
  for (const line of lines) {
    for (const [mark, count] of unseenCounts(line)) {
      counts.set(mark, (counts.get(mark) ?? 0) + count);
    }
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const named = [...counts].map(([mark, count]) => `${mark} x${count}`).join(', ');
  return [
    ...lines.map((line) => `${TEXT_MARGIN}${withUnseenShown(line)}`),
    ...(total === 0 ? [] : [`holds ${total} characters that are invisible, control or change direction: ${named}`]),
  ];
}
