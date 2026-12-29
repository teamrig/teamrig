import { contentOf, lined, objectReads, uneven, Unreadable } from "./object-reads.js";
import { withPushObjects } from "./push-objects.js";
/** The most commits one push is read for. */
const MAX_COMMITS = 200;
/** The most text one push is read for, all its texts together. */
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
/** Every printable letter of ASCII, which the headers of an object are written in whatever its encoding. */
const ASCII = Buffer.from(Array.from({ length: 95 }, (_, index) => index + 32));
/** The whole object as text, in the encoding its header names. */
function decoded(bytes) {
    const [header = ''] = bytes.toString('latin1').split('\n\n', 1);
    const [label = 'utf-8', ...more] = [...header.matchAll(/^encoding (.*)$/gm)].map(([, name]) => name);
    try {
        const decoder = new TextDecoder(label);
        if (more.length === 0 && decoder.decode(ASCII) === ASCII.toString('latin1')) {
            return decoder.decode(bytes);
        }
    }
    catch {
        // The platform does not know the encoding.
    }
    throw new Unreadable('a commit or tag has an encoding the check does not know');
}
/** An object's lines about people, and all the rest of it. */
function partsOf(text, inMerge = false) {
    const end = text.indexOf('\n\n');
    const people = [];
    const rest = [];
    // A header goes on in each line that starts with a space.
    for (const field of (end < 0 ? text : text.slice(0, end)).split(/\n(?! )/)) {
        if (/^(?:author|committer|tagger) /.test(field)) {
            people.push(field);
        }
        else if (!inMerge && field.startsWith('mergetag ')) {
            // The whole tag a merge took in, with a tagger of its own.
            const tag = partsOf(field.slice('mergetag '.length).replaceAll('\n ', '\n'), true);
            people.push(...tag.people);
            rest.push(tag.rest);
        }
        else {
            rest.push(field);
        }
    }
    return { people, rest: rest.join('\n') + (end < 0 ? '' : text.slice(end)) };
}
function objectTexts(where, text) {
    const { people, rest } = partsOf(text);
    return [...people.map((person) => ({ where: 'person', text: person })), { where, text: rest }];
}
/** The texts of the tags and files among `ids` and of all that the tags name, with the commits they lead to. */
async function namedBy(ids, shown, reads) {
    const seen = new Set(shown);
    const texts = [];
    const commits = [];
    const fresh = (named) => [...new Set(named)].filter((id) => !seen.has(id));
    for (let next = fresh(ids); next.length > 0;) {
        next.forEach((id) => seen.add(id));
        const { commit, tag, tree, blob } = await reads.kindsOf(next);
        if (tree.length > 0) {
            throw new Unreadable('a ref of the push names a folder, not a commit');
        }
        commits.push(...commit);
        for (const bytes of await reads.objects(blob)) {
            texts.push({ where: 'file', text: contentOf(bytes) ?? '' });
        }
        const targets = [];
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
async function newCommits(commits, shown, reads) {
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
export async function pushTexts(refs, shown, dir, deps) {
    const names = refs.map(({ dst }) => ({ where: 'ref', text: dst }));
    if (refs.length === 0) {
        return { kind: 'read', texts: names };
    }
    try {
        return await withPushObjects(dir, deps, async (git, shallow) => {
            const reads = objectReads(git, shallow);
            const named = await namedBy(refs.map(({ id }) => id), shown, reads);
            const commits = await newCommits(named.commits, shown, reads);
            const objects = await reads.objects(commits);
            const texts = [...names, ...named.texts, ...objects.flatMap((bytes) => objectTexts('commit', decoded(bytes)))].filter(({ text }) => text !== '');
            if (texts.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0) > MAX_TEXT_BYTES) {
                throw new Unreadable('the push holds more text than the check reads');
            }
            return { kind: 'read', texts };
        });
    }
    catch (error) {
        if (error instanceof Unreadable) {
            return error.answer;
        }
        throw error;
    }
}
