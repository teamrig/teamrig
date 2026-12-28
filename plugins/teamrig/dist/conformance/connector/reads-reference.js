import { outsideText, SEARCH_PAGE } from "../../plugin-api/index.js";
/** The ways a reference tracker's reads can be told to lie, each one a mistake a real adapter could make. */
export const READS_LIES = ['staleState', 'dropsLabels', 'missingAsRead', 'dropsCommentText', 'newestFirst', 'missingAsSilent', 'ignoresWords', 'ignoresState', 'ignoresKind', 'noMore'];
const REPO = 'acme/app';
function holdsEvery(issue, words) {
    const text = `${issue.title}\n${issue.body}`.toLowerCase();
    return words
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word !== '')
        .every((word) => text.includes(word));
}
/**
 * A tracker's reads held in memory, doing what the contract asks: what the kit's own spec runs the cases against.
 * Its lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referenceReads(options = {}) {
    const lies = new Set(options.lies ?? []);
    const issues = new Map();
    const remarks = new Map();
    const thread = (target) => {
        const held = target.repo === REPO ? issues.get(target.number) : undefined;
        if (held === undefined) {
            return Promise.resolve(lies.has('missingAsRead') ? { kind: 'read', thread: { title: outsideText(''), body: outsideText(''), state: 'open', labels: [], assignees: [], pull: false } } : { kind: 'missing' });
        }
        return Promise.resolve({
            kind: 'read',
            thread: {
                title: outsideText(held.title),
                body: outsideText(held.body),
                state: lies.has('staleState') ? 'open' : held.state,
                labels: lies.has('dropsLabels') ? [] : [...held.labels],
                assignees: [...held.assignees],
                pull: false,
            },
        });
    };
    const threadComments = (target) => {
        if (target.repo !== REPO || !issues.has(target.number)) {
            return Promise.resolve(lies.has('missingAsSilent') ? { kind: 'read', comments: [], more: false } : { kind: 'missing' });
        }
        const comments = (remarks.get(target.number) ?? []).map(({ by, body }, at) => ({
            at: new Date(Date.UTC(2026, 0, 1, 9, at)).toISOString(),
            login: by,
            authorAssociation: '',
            authorKind: '',
            body: outsideText(lies.has('dropsCommentText') ? '' : body),
        }));
        return Promise.resolve({ kind: 'read', comments: lies.has('newestFirst') ? comments.reverse() : comments, more: false });
    };
    const searchIssues = (repo, query) => {
        if (repo !== REPO) {
            return Promise.resolve({ kind: 'failed', reason: `no place ${repo}` });
        }
        if (query.kind === 'pull' && !lies.has('ignoresKind')) {
            return Promise.resolve({ kind: 'found', issues: [], more: false });
        }
        const matches = [...issues]
            .filter(([, issue]) => lies.has('ignoresWords') || holdsEvery(issue, query.words))
            .filter(([, issue]) => lies.has('ignoresState') || query.state === 'all' || issue.state === query.state)
            .map(([number, issue]) => ({ target: { repo: REPO, number }, title: outsideText(issue.title), state: issue.state, pull: false }));
        return Promise.resolve({ kind: 'found', issues: matches.slice(0, SEARCH_PAGE), more: !lies.has('noMore') && matches.length > SEARCH_PAGE });
    };
    let last = 0;
    const world = {
        repo: REPO,
        file: (filing) => {
            last += 1;
            issues.set(last, { title: filing.title, body: filing.body, state: filing.state ?? 'open', labels: filing.labels ?? [], assignees: filing.assignees ?? [] });
            return { repo: REPO, number: last };
        },
        remark: (target, comment) => {
            remarks.set(target.number, [...(remarks.get(target.number) ?? []), comment]);
        },
    };
    return { port: { thread, commentReads: { threadComments }, search: { searchIssues } }, world };
}
/** A liar that makes every mistake of the reads at once. */
export function yesReads() {
    return referenceReads({ lies: READS_LIES });
}
/** A liar that claims every read and can do none: it holds no issue, reads no comment and finds nothing. */
export function nothingReads() {
    return {
        world: referenceReads().world,
        port: {
            thread: () => Promise.resolve({ kind: 'missing' }),
            commentReads: { threadComments: () => Promise.resolve({ kind: 'read', comments: [], more: false }) },
            search: { searchIssues: () => Promise.resolve({ kind: 'found', issues: [], more: false }) },
        },
    };
}
