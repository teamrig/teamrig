/** The statuses whose work is still open on a branch: a verifying task's change has landed. */
export const OPEN_WORK = new Set(['open', 'in-progress', 'waiting']);
/** How many shared files a line names before it counts the rest. */
const SHOWN_FILES = 3;
/** The files and areas two tasks share, as one line names them: `files a, b, c and 2 more; areas x`. */
export function sharedText(overlap) {
    const parts = [];
    if (overlap.files.length > 0) {
        const more = overlap.files.length - SHOWN_FILES;
        parts.push(`files ${overlap.files.slice(0, SHOWN_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
    }
    if (overlap.areas.length > 0) {
        parts.push(`areas ${overlap.areas.join(', ')}`);
    }
    return parts.join('; ');
}
/** Whether one of the two tasks plans after the other or waits on it: their owners have agreed an order. */
export function haveOrder(a, b) {
    const follows = (later, first) => later.after.includes(first.id) || later.waits.some((wait) => wait.kind === 'task' && wait.id === first.id);
    return follows(a, b) || follows(b, a);
}
/** Each changed file once, as `owner/name:path` with the repository in lowercase. */
function fileKeys(work) {
    return new Set(work.flatMap((files) => files.paths.map((path) => `${files.repo.toLowerCase()}:${path}`)));
}
function areaSet(work, areas) {
    return new Set(work.flatMap((files) => files.paths.flatMap((path) => areas.areasOf(files.repo, path))));
}
/**
 * The tasks of `others` that share a file or an area with `task`, with no agreed order between them, in the order
 * given. A task with no files shares nothing.
 */
export function overlapsOf(task, others, filesOf, areas) {
    const unordered = [...others].filter((other) => other.id !== task.id && !haveOrder(task, other));
    return sharingWork(filesOf.get(task.id) ?? [], unordered, filesOf, areas);
}
/**
 * The tasks of `others` whose files (`filesOf`) share a file or an area with `work`, in the order given: a task's own
 * branches, or an outside pull request's paths. No work shares nothing.
 */
export function sharingWork(work, others, filesOf, areas) {
    const ownFiles = fileKeys(work);
    const ownAreas = areaSet(work, areas);
    if (ownFiles.size === 0) {
        return [];
    }
    const found = [];
    for (const other of others) {
        const theirs = filesOf.get(other.id) ?? [];
        const files = [...fileKeys(theirs)].filter((key) => ownFiles.has(key));
        const shared = [...areaSet(theirs, areas)].filter((label) => ownAreas.has(label));
        if (files.length > 0 || shared.length > 0) {
            found.push({ task: other, files, areas: shared });
        }
    }
    return found;
}
