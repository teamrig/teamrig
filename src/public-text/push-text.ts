import { contentOf, lined, objectReads, uneven, Unreadable, type ObjectReads } from './object-reads.ts';
import { addedTexts } from './push-lines.ts';
import { withPushObjects, type PushObjectsDeps, type UnreadObjects } from './push-objects.ts';
import type { SentRef } from './push-refs.ts';

/**
 * Every text a push would add to a public repository (#3599 slice 2a), read from the objects it sends. What the code
 * host already shows is left out. Either all of it is read, or the push is unreadable as a whole. One thing is left
 * out: the content of a file that holds NUL bytes and is not UTF-16.
 */

/** One text of a push, with the kind of place a reader would find it in. */
export interface PushText {
  /**
   * - `ref`: the full name of a branch or tag on the other side
   * - `person`: an author, committer or tagger line, which holds an address by its nature
   * - `commit`, `tag`: the rest of the object, its message and every other header
   * - `path`: the path of a file that is new or has a new name
   * - `file`: lines a commit adds to a file, those of one place together, or the whole file a ref names
   */
  readonly where: 'ref' | 'person' | 'commit' | 'tag' | 'path' | 'file';
  readonly text: string;
}

export type PushTexts = { readonly kind: 'read'; readonly texts: readonly PushText[] } | UnreadObjects;

/** The most commits one push is read for. */
const MAX_COMMITS = 200;
/** The most text one push is read for, all its texts together. */
const MAX_TEXT_BYTES = 4 * 1024 * 1024;

/** Every printable letter of ASCII, which the headers of an object are written in whatever its encoding. */
const ASCII = Buffer.from(Array.from({ length: 95 }, (_, index) => index + 32));

/** The whole object as text, in the encoding its header names. */
function decoded(bytes: Buffer): string {
  const [header = ''] = bytes.toString('latin1').split('\n\n', 1);
  const [label = 'utf-8', ...more] = [...header.matchAll(/^encoding (.*)$/gm)].map(([, name]) => name);
  try {
    const decoder = new TextDecoder(label);
    if (more.length === 0 && decoder.decode(ASCII) === ASCII.toString('latin1')) {
      return decoder.decode(bytes);
    }
  } catch {
    // The platform does not know the encoding.
  }
  throw new Unreadable('a commit or tag has an encoding the check does not know');
}

interface ObjectParts {
  readonly people: readonly string[];
  readonly rest: string;
}

/** An object's lines about people, and all the rest of it. */
function partsOf(text: string, inMerge = false): ObjectParts {
  const end = text.indexOf('\n\n');
  const people: string[] = [];
  const rest: string[] = [];
  // A header goes on in each line that starts with a space.
  for (const field of (end < 0 ? text : text.slice(0, end)).split(/\n(?! )/)) {
    if (/^(?:author|committer|tagger) /.test(field)) {
      people.push(field);
    } else if (!inMerge && field.startsWith('mergetag ')) {
      // The whole tag a merge took in, with a tagger of its own.
      const tag = partsOf(field.slice('mergetag '.length).replaceAll('\n ', '\n'), true);
      people.push(...tag.people);
      rest.push(tag.rest);
    } else {
      rest.push(field);
    }
  }
  return { people, rest: rest.join('\n') + (end < 0 ? '' : text.slice(end)) };
}

function objectTexts(where: 'commit' | 'tag', text: string): readonly PushText[] {
  const { people, rest } = partsOf(text);
  return [...people.map((person): PushText => ({ where: 'person', text: person })), { where, text: rest }];
}

/** The texts of the tags and files among `ids` and of all that the tags name, with the commits they lead to. */
async function namedBy(ids: readonly string[], shown: readonly string[], reads: ObjectReads): Promise<{ readonly texts: readonly PushText[]; readonly commits: readonly string[] }> {
  const seen = new Set(shown);
  const texts: PushText[] = [];
  const commits: string[] = [];
  const fresh = (named: readonly string[]): readonly string[] => [...new Set(named)].filter((id) => !seen.has(id));
  for (let next = fresh(ids); next.length > 0; ) {
    next.forEach((id) => seen.add(id));
    const { commit, tag, tree, blob } = await reads.kindsOf(next);
    if (tree.length > 0) {
      throw new Unreadable('a ref of the push names a folder, not a commit');
    }
    commits.push(...commit);
    for (const bytes of await reads.objects(blob)) {
      texts.push({ where: 'file', text: contentOf(bytes) ?? '' });
    }
    const targets: string[] = [];
    for (const bytes of await reads.objects(tag)) {
      const text = decoded(bytes);
      const [, target] = /^object ([0-9a-f]+)\n/.exec(text) ?? [];
      if (target === undefined) {
        throw uneven();
      }
      targets.push(target);
      texts.push(...objectTexts('tag', text));
    }
    next = fresh(targets);
  }
  return { texts, commits };
}

/** The commits that are reached from `commits` and from nothing the host shows. */
async function newCommits(commits: readonly string[], shown: readonly string[], reads: ObjectReads): Promise<readonly string[]> {
  if (commits.length === 0) {
    return [];
  }
  // One more than is read, to know a push that holds more. On stdin, as a long list does not fit a command line.
  const listed = await reads.ask(['rev-list', `--max-count=${MAX_COMMITS + 1}`, '--stdin'], lined([...commits, ...shown.map((id) => `^${id}`)]));
  const ids = listed.toString('latin1').split('\n');
  if (ids.pop() !== '' || !ids.every((id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) {
    throw uneven();
  }
  if (ids.length > MAX_COMMITS) {
    throw new Unreadable('the push holds more commits than the check reads');
  }
  return ids;
}

/** Every text that sending `refs` from the clone in `dir` would add to what `shown`, ids the clone holds, already gives anyone. */
export async function pushTexts(refs: readonly SentRef[], shown: readonly string[], dir: string, deps: PushObjectsDeps): Promise<PushTexts> {
  const names = refs.map(({ dst }): PushText => ({ where: 'ref', text: dst }));
  if (refs.length === 0) {
    return { kind: 'read', texts: names };
  }
  try {
    return await withPushObjects(dir, deps, async (git, shallow): Promise<PushTexts> => {
      const reads = objectReads(git, shallow);
      const named = await namedBy(refs.map(({ id }) => id), shown, reads);
      const commits = await newCommits(named.commits, shown, reads);
      const objects = await reads.objects(commits);
      const added = await addedTexts(commits, reads);
      const texts = [...names, ...named.texts, ...objects.flatMap((bytes) => objectTexts('commit', decoded(bytes))), ...added].filter(({ text }) => text !== '');
      if (texts.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0) > MAX_TEXT_BYTES) {
        throw new Unreadable('the push holds more text than the check reads');
      }
      return { kind: 'read', texts };
    });
  } catch (error) {
    if (error instanceof Unreadable) {
      return error.answer;
    }
    throw error;
  }
}
