import { placeOf } from "./push-destination.js";
const SERVICE = 'git-upload-pack';
const LISTING_TYPE = `application/x-${SERVICE}-advertisement`;
const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const PEELED = '^{}';
/** The one name a repository with no refs lists, to have a line for what its server can do. */
const NO_REFS = 'capabilities^{}';
/** The end mark of a part of the answer, a length that stands for no line. */
const FLUSH = 0;
/** The bytes a line's length takes, which it counts too. */
const LENGTH_BYTES = 4;
/** The lines of `body`, null for each end mark; undefined when a length does not fit. It counts bytes, as the lengths do. */
function pktLines(body) {
    const bytes = Buffer.from(body, 'utf8');
    const lines = [];
    let at = 0;
    while (at < bytes.length) {
        const digits = bytes.toString('latin1', at, at + LENGTH_BYTES);
        const length = /^[0-9a-f]{4}$/i.test(digits) ? Number.parseInt(digits, 16) : undefined;
        if (length === undefined || (length !== FLUSH && length <= LENGTH_BYTES) || at + length > bytes.length) {
            return undefined;
        }
        lines.push(length === FLUSH ? null : bytes.toString('utf8', at + LENGTH_BYTES, at + length).replace(/\n$/, ''));
        at += length === FLUSH ? LENGTH_BYTES : length;
    }
    return lines;
}
/** The listing an answer holds; undefined for a refused one, which is every answer that is not a whole list. */
export function listingOf(answer) {
    if (answer.kind === 'failed' || answer.status !== 200 || answer.headers['content-type'] !== LISTING_TYPE) {
        return undefined;
    }
    const [service, serviceEnd, ...rest] = pktLines(answer.body) ?? [];
    // The end mark also follows the service line, so only one that is the very last thing says the list is whole.
    if (service !== `# service=${SERVICE}` || serviceEnd !== null || rest.pop() !== null) {
        return undefined;
    }
    const refs = new Map();
    const peeled = [];
    let before = '';
    for (const [index, line] of rest.entries()) {
        // The first line also holds what the server can do.
        const [ref = '', ...abilities] = line?.split('\0') ?? [];
        const [, id, name] = /^([0-9a-f]{40}|[0-9a-f]{64}) (HEAD(?:\^\{\})?|refs\/\S+|capabilities\^\{\})$/.exec(ref) ?? [];
        if (id === undefined || name === undefined || abilities.length !== (index === 0 ? 1 : 0)) {
            return undefined;
        }
        if (name === NO_REFS) {
            return rest.length === 1 ? { refs, peeled } : undefined;
        }
        if (name.endsWith(PEELED)) {
            if (name !== before + PEELED) {
                return undefined;
            }
            if (name.startsWith(TAGS)) {
                peeled.push(id);
            }
        }
        else if (name.startsWith(HEADS) || name.startsWith(TAGS)) {
            refs.set(name, id);
        }
        before = name;
    }
    return rest.length === 0 ? undefined : { refs, peeled };
}
const OWNER = /^[a-z0-9][a-z0-9_-]*$/i;
const NAME = /^(?!\.{1,2}$)[\w.-]+$/;
/** The address of a repository's list of refs; undefined for a name the host would not take. */
function listingUrl(codeHost, repo) {
    const [owner = '', name = '', ...more] = repo.split('/');
    return OWNER.test(owner) && NAME.test(name) && more.length === 0 ? `https://${codeHost}/${owner}/${name}.git/info/refs?service=${SERVICE}` : undefined;
}
/** The most repositories one push has asked. */
const MAX_ASKED = 8;
/** The share of the time left the listings get together, so that a slow host leaves some for the reads after them. */
const LISTING_SHARE = 0.5;
/** The remote a row of `git remote -v` fetches from and its address; undefined for any other row. A partial clone's row ends with its filter. */
export function fetchRow(row) {
    // The filter part ends at the next bracket of either kind, so a long row of open ones is still read in linear time.
    const [, remote, url] = /^([^\t]+)\t(.*) \(fetch\)(?: \[[^[\]]*\])?$/.exec(row) ?? [];
    return remote === undefined || url === undefined ? undefined : { remote, url };
}
/** The repositories on the code host the clone fetches from, each with the first remote that does. */
async function fetchedFrom(dir, deps) {
    const { status, stdout } = await deps.git(dir, ['remote', '-v']);
    const remotes = new Map();
    for (const line of status === 0 ? stdout.split(/\r?\n/) : []) {
        const row = fetchRow(line);
        // The address is as git rewrites it and may hold a key, so nothing but its place goes on.
        const place = row === undefined ? undefined : placeOf(row.url, deps);
        if (row !== undefined && place?.kind === 'repo' && !remotes.has(place.repo)) {
            remotes.set(place.repo, row.remote);
        }
    }
    return remotes;
}
/** What a push to `places` from the clone in `dir` need not be read for, by what the host shows of them and of the clone's other remotes. */
export async function shownAlready(places, dir, deps) {
    const remotes = await fetchedFrom(dir, deps);
    const own = places.flatMap((place) => (place.kind === 'repo' ? [place.repo] : []));
    const asked = [...new Set([...own, ...remotes.keys()])].slice(0, MAX_ASKED);
    const timeoutMs = Math.floor(deps.deadline.part(LISTING_SHARE).left());
    const answers = await Promise.all(asked.map(async (repo) => {
        const url = listingUrl(deps.codeHost, repo);
        // No header at all: with a saved key the host would also list what only the team can see.
        return [repo, url === undefined || timeoutMs === 0 ? undefined : listingOf(await deps.clientOf(timeoutMs).send({ method: 'GET', url }))];
    }));
    const listings = new Map(answers.filter((answer) => answer[1] !== undefined));
    const listed = new Set([...listings.values()].flatMap(({ refs, peeled }) => [...refs.values(), ...peeled]));
    // git writes the id alone for an object the clone holds, and `<id> missing` for another.
    const held = listed.size === 0 ? undefined : await deps.git(dir, ['cat-file', '--batch-check=%(objectname)'], [...listed, ''].join('\n'));
    if (held?.status !== 0) {
        return { listings, ids: [], movedOn: [] };
    }
    const rows = new Set(held.stdout.split(/\r?\n/));
    const lacksBranch = ({ refs }) => [...refs].some(([name, id]) => name.startsWith(HEADS) && !rows.has(id));
    return {
        listings,
        ids: [...listed].filter((id) => rows.has(id)),
        movedOn: [...listings].filter(([, listing]) => lacksBranch(listing)).map(([repo]) => ({ repo, remote: remotes.get(repo) })),
    };
}
/**
 * The refs of a push that go to one of `places` or more, its marks settled by what each one lists. A place with no
 * listing settles none, so every marked ref counts as sent there. So does a followed tag that only the other side's
 * own refs may reach, unless the place has it.
 */
export function sentRefs(refs, places, listings) {
    const there = places.map((place) => (place.kind === 'repo' ? listings.get(place.repo)?.refs : undefined));
    return refs.filter(({ dst, only }) => only === undefined || there.some((listed) => listed === undefined || listed.has(dst) === (only === 'known')));
}
