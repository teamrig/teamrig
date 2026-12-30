import { isRecord } from "../core/guards.js";
import { refOf } from "../issues/ref.js";
import { ACTIVE_STATUSES, isIssueRef } from "../register/model.js";
import { DESIGN_LABEL } from "../issues/design-label.js";
/**
 * Moving a team's tasks to GitHub issues (`teamrig issue migrate`): a file of rows, one per task, says for each task
 * whether it becomes an issue, with the public wording the team wrote for it, or stays on the team's own list
 * with a reason. Each issue row opens one issue and points the task's ref at it, so the sync (plan.ts) knows the
 * issue is that task's and adds no second one; the task keeps its own text, owner, priority and status. A ref that
 * is no issue (a note of where the task came from) gives way to the issue: the register's history keeps it, and the
 * update's note names it, so it is never lost and never posted.
 */
/** The priorities a row gives, as the sync reads them back from an issue's labels (map.ts). */
const PRIORITY_LABELS = ['p1', 'p2', 'p3'];
/**
 * A row's kind of work, and the GitHub label each one gets: a bug stays `bug`, a task is an `enhancement`, and a
 * design question is a design issue (issues/design-label.ts), talk until it is agreed.
 */
const TYPE_LABELS = { bug: 'bug', task: 'enhancement', design: DESIGN_LABEL };
const ROW_TYPES = ['bug', 'task', 'design'];
/** The priority label of a task's priority: p0 and p1 are `p1`, the sync's highest, p2 is `p2`, any lower `p3`. */
export function priorityLabelOf(priority) {
    return priority <= 1 ? 'p1' : priority === 2 ? 'p2' : 'p3';
}
/** The labels an issue gets: its kind of work, then its priority. */
export function issueLabels(type, priority) {
    return [TYPE_LABELS[type], priority];
}
/** The keys an issue row holds, and no other. */
const ISSUE_KEYS = new Set(['id', 'decision', 'repo', 'type', 'priority', 'title', 'body']);
/** The keys a row that keeps its task local holds, and no other. */
const LOCAL_KEYS = new Set(['id', 'decision', 'reason']);
/** The longest title GitHub takes for an issue. */
export const MAX_TITLE = 256;
/**
 * The rows of a JSON-lines file, one object a line, blank lines skipped. Refused, naming the line, when a line is not
 * JSON, holds a key its kind does not take or lacks one, names a task twice, or holds wording `gate` lets no one post.
 */
export function parseMigrateRows(text, gate) {
    const rows = [];
    const seen = new Set();
    const lines = text.split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
        if (line.trim() === '') {
            continue;
        }
        const row = parseRow(line, gate);
        if (!row.ok) {
            return { ok: false, error: `line ${index + 1}: ${row.error}` };
        }
        if (seen.has(row.value.id)) {
            return { ok: false, error: `line ${index + 1}: ${row.value.id} has a row already` };
        }
        seen.add(row.value.id);
        rows.push(row.value);
    }
    return { ok: true, value: rows };
}
function parseRow(line, gate) {
    let raw;
    try {
        raw = JSON.parse(line);
    }
    catch {
        return { ok: false, error: 'not JSON' };
    }
    if (!isRecord(raw)) {
        return { ok: false, error: 'not an object' };
    }
    const id = raw['id'];
    if (typeof id !== 'string' || !/^T\d+$/u.test(id)) {
        return { ok: false, error: 'id is not a task id such as T12' };
    }
    const decision = raw['decision'];
    if (decision === 'local') {
        return localRow(raw, id);
    }
    if (decision === 'issue') {
        return issueRow(raw, id, gate);
    }
    return { ok: false, error: `${id}: decision is neither "issue" nor "local"` };
}
/** The first key of `raw` outside `keys`, or of `keys` missing from `raw`, as an error; undefined when they match. */
function keyProblem(raw, id, keys) {
    const extra = Object.keys(raw).find((key) => !keys.has(key));
    if (extra !== undefined) {
        return `${id}: unknown key ${extra}`;
    }
    const missing = [...keys].find((key) => !(key in raw));
    return missing === undefined ? undefined : `${id}: no ${missing}`;
}
function localRow(raw, id) {
    const problem = keyProblem(raw, id, LOCAL_KEYS);
    const reason = raw['reason'];
    if (problem !== undefined) {
        return { ok: false, error: problem };
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
        return { ok: false, error: `${id}: reason is empty` };
    }
    return { ok: true, value: { decision: 'local', id, reason: reason.trim() } };
}
function issueRow(raw, id, gate) {
    const problem = keyProblem(raw, id, ISSUE_KEYS);
    if (problem !== undefined) {
        return { ok: false, error: problem };
    }
    const { repo, type, priority, title, body } = raw;
    if (typeof repo !== 'string' || typeof title !== 'string' || typeof body !== 'string') {
        return { ok: false, error: `${id}: repo, title and body are text` };
    }
    const kind = ROW_TYPES.find((one) => one === type);
    if (kind === undefined) {
        return { ok: false, error: `${id}: type is not one of ${ROW_TYPES.join(', ')}` };
    }
    const label = PRIORITY_LABELS.find((one) => one === priority);
    if (label === undefined) {
        return { ok: false, error: `${id}: priority is not one of ${PRIORITY_LABELS.join(', ')}` };
    }
    const text = publicIssueText(id, title, body, gate);
    if (!text.ok) {
        return text;
    }
    return { ok: true, value: { decision: 'issue', id, repo: repo.trim().toLowerCase(), type: kind, priority: label, ...text.value } };
}
/**
 * The shape every issue teamrig opens has, refused in the name of `who` (a task id, or the new task): a one-line title
 * of 1 to {@link MAX_TITLE} characters and a body. What the wording may say is the gate's to judge.
 */
export function issueShape(who, title, body) {
    const shown = title.trim();
    if (shown === '' || shown.length > MAX_TITLE || /[\r\n]/u.test(shown)) {
        return { ok: false, error: `${who}: the title is one line of 1 to ${MAX_TITLE} characters` };
    }
    if (body.trim() === '') {
        return { ok: false, error: `${who}: the body is empty` };
    }
    return { ok: true, value: { title: shown, body: body.trim() } };
}
/**
 * An issue's wording once it has its shape and `gate` lets its title and its body be posted: what a migrate row and
 * `add --issue` both open, the second with no preview a reviewer reads first.
 */
export function publicIssueText(who, title, body, gate) {
    const shaped = issueShape(who, title, body);
    if (!shaped.ok) {
        return shaped;
    }
    const inTitle = gate({ subject: `${who}'s title`, kind: 'issue', text: shaped.value.title });
    if (inTitle.kind === 'refused') {
        return { ok: false, error: inTitle.reason };
    }
    const inBody = gate({ subject: `${who}'s body`, kind: 'issue', text: shaped.value.body });
    if (inBody.kind === 'refused') {
        return { ok: false, error: inBody.reason };
    }
    return { ok: true, value: { ...shaped.value, posts: { title: inTitle.text, body: inBody.text }, notes: [...inTitle.notes, ...inBody.notes] } };
}
/** The labels an issue row's issue gets: its kind of work, then its priority. */
export function rowLabels(row) {
    return issueLabels(row.type, row.priority);
}
/**
 * What the rows do to the team's tasks. An issue row opens an issue only for a live task holding no issue ref, in
 * one of the team's `repos`, that the caller may change (`judge`); any other is skipped with its reason, so a rerun
 * after a stop skips each task already holding its issue. A ref that is no issue is replaced, and its create names
 * it. A live task no row names is listed, so none is left behind unseen.
 */
export function planMigration(rows, tasks, repos, judge) {
    const creates = [];
    const local = [];
    const skipped = [];
    for (const row of rows) {
        const task = tasks.get(row.id);
        const reason = skipReason(row, task, repos, judge);
        if (reason !== undefined) {
            skipped.push({ id: row.id, reason });
        }
        else if (row.decision === 'local') {
            local.push(row);
        }
        else {
            creates.push({
                id: row.id,
                draft: { repo: row.repo, ...row.posts, labels: rowLabels(row) },
                wording: { title: row.title, body: row.body },
                replaces: task?.ref ?? null,
                notes: row.notes,
            });
        }
    }
    const named = new Set(rows.map((row) => row.id));
    const unrowed = [...tasks.values()].filter((task) => ACTIVE_STATUSES.includes(task.status) && !named.has(task.id)).map((task) => task.id);
    return { creates, local, skipped, unrowed };
}
function skipReason(row, task, repos, judge) {
    if (task === undefined) {
        return 'no such task in the working set';
    }
    if (!ACTIVE_STATUSES.includes(task.status)) {
        return `the task is ${task.status}`;
    }
    if (row.decision === 'local') {
        return undefined;
    }
    if (isIssueRef(task.ref)) {
        return `the task has its issue already: ${task.ref}`;
    }
    if (!repos.includes(row.repo)) {
        return `${row.repo} is not one of github.repos (${repos.join(', ')})`;
    }
    return judge(task, refOf({ repo: row.repo, number: 1 }));
}
/**
 * The plan as a Markdown page for a reviewer: every issue in full (task, repository, labels, title, body), each
 * task kept local with its reason, each skipped row with why, the live tasks no row names, and the counts.
 */
export function previewMarkdown(plan) {
    const issues = plan.creates.flatMap((create) => [
        `### ${create.id} → ${create.draft.repo} [${create.draft.labels.join(', ')}]`,
        '',
        ...(create.replaces === null ? [] : [`Replaces the task's ref ${create.replaces} (kept in the task's history, not posted).`, '']),
        `**${create.wording.title}**`,
        '',
        create.wording.body,
        '',
        '---',
        '',
    ]);
    const list = (items) => (items.length === 0 ? ['None.', ''] : [...items.map((item) => `- ${item}`), '']);
    return [
        '# issue migrate preview',
        '',
        countsLine(plan),
        '',
        '## Issues to open',
        '',
        ...(issues.length === 0 ? ['None.', ''] : issues),
        '## Kept local',
        '',
        ...list(plan.local.map((row) => `${row.id}: ${row.reason}`)),
        '## Skipped',
        '',
        ...list(plan.skipped.map((skip) => `${skip.id}: ${skip.reason}`)),
        '## Live tasks with no row',
        '',
        ...list(plan.unrowed),
    ].join('\n');
}
/** The note an issue ref's update carries when it replaces a ref, so the task's history says what it was. */
export function replacedRefNote(old) {
    return `ref was: ${old}`;
}
/** The plan's counts on one line. */
export function countsLine(plan) {
    return `${plan.creates.length} issue(s) to open, ${plan.local.length} kept local, ${plan.skipped.length} skipped, ${plan.unrowed.length} live task(s) with no row`;
}
