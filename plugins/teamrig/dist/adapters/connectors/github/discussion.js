import { isRecord, openPostText, plainLine } from "../../../plugin-api/index.js";
import { CATEGORY_NODE_ID, discussionCreateCall, REPO_NODE_ID } from "./gh.js";
import { discussionCategoriesArgs } from "./queries.js";
/** The `data` record of a GraphQL answer gh printed, or undefined when it holds none. */
function dataOf(stdout) {
    let answer;
    try {
        answer = JSON.parse(stdout);
    }
    catch {
        return undefined;
    }
    const data = isRecord(answer) ? answer['data'] : undefined;
    return isRecord(data) ? data : undefined;
}
/** One category node, or undefined when its id or name is off its shape. */
function categoryIn(node) {
    if (!isRecord(node)) {
        return undefined;
    }
    const { id, name } = node;
    return typeof id === 'string' && CATEGORY_NODE_ID.test(id) && typeof name === 'string' ? { id, name } : undefined;
}
/** A repository's discussions from the answer to queries.ts DISCUSSION_CATEGORIES_QUERY; a category off its shape is left out. */
export function repoDiscussionsIn(stdout) {
    const repository = dataOf(stdout)?.['repository'];
    if (!isRecord(repository)) {
        return undefined;
    }
    const { id, hasDiscussionsEnabled: on, discussionCategories: list } = repository;
    const nodes = isRecord(list) ? list['nodes'] : undefined;
    if (typeof id !== 'string' || !REPO_NODE_ID.test(id) || typeof on !== 'boolean' || !Array.isArray(nodes)) {
        return undefined;
    }
    return { id, on, categories: nodes.map(categoryIn).filter((category) => category !== undefined) };
}
/** A discussion's page as GitHub prints one, ending in its number. */
const DISCUSSION_PAGE = /^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/discussions\/([1-9][0-9]*)$/u;
/** The new discussion's number and page, from the answer to gh.ts DISCUSSION_MUTATION, when the two agree. */
export function openedDiscussionIn(stdout) {
    const created = dataOf(stdout)?.['createDiscussion'];
    const discussion = isRecord(created) ? created['discussion'] : undefined;
    if (!isRecord(discussion)) {
        return undefined;
    }
    const { number, url } = discussion;
    return typeof number === 'number' && typeof url === 'string' && DISCUSSION_PAGE.exec(url)?.[1] === String(number) ? { number, url } : undefined;
}
/**
 * Opens one discussion: reads the repository's node id and categories, then sends the one mutation. Discussions
 * turned off and a category that is not there are refused before the write. A category is found by its name in any
 * case, as a person types it.
 */
export async function openDiscussionThrough(calls, draft) {
    const { repo, category, title, body } = draft;
    const [owner = '', name = ''] = repo.split('/');
    const what = `the discussion categories of ${repo}`;
    const read = await calls.read(repo, discussionCategoriesArgs(owner, name), what);
    if (read.kind === 'failed') {
        return read;
    }
    if (read.kind === 'missing') {
        return { kind: 'refused', reason: `${repo} is not there for the access to it` };
    }
    const forum = repoDiscussionsIn(read.stdout);
    if (forum === undefined) {
        return { kind: 'refused', reason: `gh printed ${what} in a shape an opening cannot take` };
    }
    if (!forum.on) {
        return { kind: 'refused', reason: `${repo} has its discussions turned off: turn them on in its GitHub settings, under Features` };
    }
    const wanted = category.toLowerCase();
    const found = forum.categories.find((each) => each.name.toLowerCase() === wanted);
    if (found === undefined) {
        const names = forum.categories.map((each) => each.name).join(', ');
        return { kind: 'refused', reason: plainLine(`${repo} has no discussion category ${JSON.stringify(category)}: it has ${names === '' ? 'none' : names}`) };
    }
    const written = await calls.write(repo, discussionCreateCall({ repo: forum.id, category: found.id, title: openPostText(title), body: calls.stamped(openPostText(body)) }));
    if (written.kind === 'failed') {
        return written;
    }
    const opened = openedDiscussionIn(written.stdout);
    return opened === undefined ? { kind: 'failed', reason: `gh printed no discussion page: look for it on ${repo} before a rerun` } : { kind: 'opened', ...opened };
}
