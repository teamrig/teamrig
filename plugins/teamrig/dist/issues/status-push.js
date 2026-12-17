import { ACTIVE_STATUSES, GITHUB_SOURCE, isFeature } from "../register/model.js";
import { DESIGN_LABEL } from "./design-label.js";
import { targetText } from "./host.js";
import { parseRef } from "./ref.js";
/**
 * The status push (T2682): each issue a task holds shows that task's status, so a reader of the issue list sees
 * where the work stands without a teamrig team. The register is the store of record: an active task gives its
 * issue one `status:` label, a done task closes it as completed, a dropped one as not planned. The plan compares
 * the task with the issue as the host lists it now, not with what an earlier run sent, so five status changes since
 * the last run are one label swap, a run that failed half way is redone by the next, and a status label someone
 * edited by hand is set back. A person's close is never undone here: the issue stays closed and the plan names it.
 * An open issue with no assignee gets one (T2999): the login of the task's owning session, else the login the sync runs
 * as (T4581), else none; never the repository's owner, which may be an organization no one can be assigned as. An
 * issue a person assigned keeps its assignees. When the task lets the issue go, dropped or open again with no due date
 * after a start (releases), the push takes off only the assignees it would have set itself (pushedAssignees, T4578):
 * a person's or an outside taker's stay. An open design issue with no assignee gets every design assignee the team names that the repository
 * may assign (#1491), else none; the push takes none off it.
 * An open task no session has scheduled leaves its issue open to anyone (T3021): `status:open` and no assignee, so a
 * contributor sees what is free to take. A scheduled one, or one a person took, shows `status:claimed`. A goal, a
 * feature-level task (register/feature.ts), shows no status label: its parts' issues carry theirs (T3056). A task only
 * planned after another is ordered, not a goal, so it shows its status like any other (T3155).
 */
/** The label namespace the push owns: any label in it but the task's own is taken off. */
export const STATUS_LABEL_PREFIX = 'status:';
/** The labels an open issue shows: one per active status, and `claimed` for an open task that is taken. */
export const STATUS_LABELS = {
    open: `${STATUS_LABEL_PREFIX}open`,
    claimed: `${STATUS_LABEL_PREFIX}claimed`,
    'in-progress': `${STATUS_LABEL_PREFIX}in progress`,
    waiting: `${STATUS_LABEL_PREFIX}waiting`,
    verifying: `${STATUS_LABEL_PREFIX}in review`,
};
/**
 * The status labels as the push makes them in a repository that lacks one: a new repository has none, and without
 * them every change would be held. Only these five can be made (adapters/connectors/github/gh.ts allows no other
 * label create), so a push never makes a label a person did not see in the docs. The colours read on light and dark
 * backgrounds alike.
 */
export const STATUS_LABEL_SPECS = [
    { name: STATUS_LABELS.open, color: 'ededed', description: 'Open to anyone: no one has taken it yet' },
    { name: STATUS_LABELS.claimed, color: '1d76db', description: 'Taken: its assignee plans to work on it' },
    { name: STATUS_LABELS['in-progress'], color: '8957e5', description: 'Work on it is under way' },
    { name: STATUS_LABELS.waiting, color: 'fbca04', description: 'Waiting on an answer, a review or another issue' },
    { name: STATUS_LABELS.verifying, color: '0e8a16', description: 'Done, and in review until its proof exists' },
];
/**
 * The writes one run sends at most. GitHub's secondary limit on content-creating calls is 80 a minute; half of it
 * leaves room for the team's other writes (comments, the ship's pull requests) in the same minute. The rest of the
 * plan waits for the next run, which plans it again from the issues as they are then.
 */
export const PUSH_WRITES_PER_RUN = 40;
/**
 * The writes the automatic push sends in an hour at most. GitHub's secondary limit on content-creating calls is also
 * 500 an hour; half of it leaves the same room as PUSH_WRITES_PER_RUN does within the minute.
 */
export const PUSH_WRITES_PER_HOUR = 250;
/**
 * The writes one automatic push sends at most when the watch can run a sync every `probeSeconds` and the hour's
 * count of sent writes cannot be read (push-hour.ts): PUSH_WRITES_PER_RUN, lowered so that the runs of an hour stay
 * within PUSH_WRITES_PER_HOUR. An hour holds up to ceil(3600 / probeSeconds) runs (every 420 seconds: 9, at 0, 7,
 * ..., 56 minutes), so the hourly writes are split by that. 0 seconds is the watch turned off: no writes.
 */
export function autoPushWrites(probeSeconds) {
    if (probeSeconds <= 0) {
        return 0;
    }
    return Math.min(PUSH_WRITES_PER_RUN, Math.floor(PUSH_WRITES_PER_HOUR / Math.ceil(3600 / probeSeconds)));
}
/**
 * The writes one automatic push sends at most when `sent` writes went out in the last hour (T4592):
 * PUSH_WRITES_PER_RUN, or what PUSH_WRITES_PER_HOUR has left when that is less. A backlog drains at the run limit
 * until the hour is spent, however often the watch runs; 0 seconds is the watch turned off: no writes.
 */
export function hourPushWrites(probeSeconds, sent) {
    if (probeSeconds <= 0) {
        return 0;
    }
    return Math.max(0, Math.min(PUSH_WRITES_PER_RUN, PUSH_WRITES_PER_HOUR - sent));
}
/**
 * Whether a session has taken the task on: started, or given a due date. An open one with neither is work no session
 * has planned, so its issue stays open to anyone.
 */
export function scheduled(task) {
    return task.status !== 'open' || task.due !== null;
}
/**
 * Whether the task is a goal: a feature, the whole its parts make, which the issue links make the parent of their
 * issues (issues/links.ts). Its parts carry the status, so its own issue shows none. An after edge alone is plain
 * ordering (T3155): 133 tasks of one register used it so, and reading them as goals left 75 issues with no status label.
 */
export function isGoal(task) {
    return isFeature(task);
}
/** The task statuses an open pull request closing the issue shows as in review: the work is up for review, not yet ended. */
const REVIEWED_BY_PULL = new Set(['open', 'in-progress']);
/**
 * The issue a task calls for. A design issue shows no status label and no session claims it: it is talk, not work
 * to take, until it is agreed (T3096); the push assigns it to the design assignees instead (designAssigneesOf). An
 * open or in-progress task whose issue an open pull request closes shows in review (T3171): the register moves to verifying only once the change lands, while readers of the issue
 * see the fix waiting on its review now. A waiting task keeps waiting: what it waits on is the truer word.
 */
export function issueGoal(task, issue) {
    switch (task.status) {
        case 'done':
            return { open: false, reason: 'completed' };
        case 'dropped':
            return { open: false, reason: 'not-planned' };
        default: {
            if (issue.design) {
                return { open: true, label: undefined, claim: false };
            }
            const claim = scheduled(task);
            if (isGoal(task)) {
                return { open: true, label: undefined, claim };
            }
            if (issue.closingPull === true && REVIEWED_BY_PULL.has(task.status)) {
                return { open: true, label: STATUS_LABELS.verifying, claim };
            }
            if (task.status === 'open') {
                return { open: true, label: claim || issue.assigned ? STATUS_LABELS.claimed : STATUS_LABELS.open, claim };
            }
            return { open: true, label: STATUS_LABELS[task.status], claim };
        }
    }
}
/** The session-to-login map of `owners`, a login-to-session map such as `github.owners`. */
export function sessionLogins(owners) {
    const logins = new Map();
    for (const [login, session] of Object.entries(owners)) {
        if (!logins.has(session)) {
            logins.set(session, login);
        }
    }
    return logins;
}
/** The viewer of a run that has not read it yet. */
export const VIEWER_UNREAD = { kind: 'unread' };
/** The viewer as read: `login`, undefined when it could not be read. */
export function viewerRead(login) {
    return { kind: 'read', login };
}
/** The viewer's login, undefined while it is unread or when it could not be read. */
function viewerLogin(viewer) {
    return viewer.kind === 'read' ? viewer.login : undefined;
}
/** The assignees of a run whose logins the host has not been asked about yet. */
export function pushAssignees(logins, viewer, design = []) {
    return { logins, viewer, design, refused: new Set(), spelled: new Map() };
}
/**
 * Who an issue whose task `session` owns is assigned to: the session's login, else the login the sync runs as, each
 * skipped when the repository may not assign it; undefined when neither is left, and the issue stays unassigned, or
 * while the viewer is unread. Sessions are not GitHub users, so a session no login maps to cannot be named itself; the
 * repository's owner is never a fallback, as an organization owns it once moved and no one is assigned as one.
 */
export function assigneeOf(session, who) {
    for (const login of [who.logins.get(session), viewerLogin(who.viewer)]) {
        if (login !== undefined && !who.refused.has(login.toLowerCase())) {
            return who.spelled.get(login.toLowerCase()) ?? login;
        }
    }
    return undefined;
}
/**
 * Who an open design issue with no assignee is assigned to: each design assignee the repository may assign, as the host
 * spells it, in one write; undefined when none is left. A refused one is left out, never replaced: no session takes
 * design talk, so the viewer is no fallback.
 */
export function designAssigneesOf(who) {
    const logins = who.design.filter((login) => !who.refused.has(login.toLowerCase())).map((login) => who.spelled.get(login.toLowerCase()) ?? login);
    return logins.length === 0 ? undefined : logins;
}
/**
 * Whether the task lets its issue go: dropped, or open again with no due date after it was started, so no session
 * plans it now (T4578). A task never started is not let go: the sync imports an issue a person assigned to a team login
 * as an open task with no due date, and that assignee is the person's. A done task keeps its assignee, who did the work.
 */
export function releases(task) {
    return task.status === 'dropped' || (!scheduled(task) && task.startedAt !== null);
}
/**
 * The assignees of `issue` the push itself would have set for a task `session` owns, as the host spells them: the
 * session's login or the login the sync runs as, the two assigneeOf picks from (the viewer only once read). Any other
 * assignee is a person's or an outside taker's, and stays; so does the repository's owner, which pushes before T4581
 * assigned, as a person may have assigned it too. GitHub logins match whatever their case. The push keeps no record of
 * its writes, so a person who assigned one of those same logins reads as the push.
 */
export function pushedAssignees(session, issue, who) {
    const own = new Set([who.logins.get(session), viewerLogin(who.viewer)].flatMap((login) => (login === undefined ? [] : [login.toLowerCase()])));
    return issue.assignees.filter((login) => own.has(login.toLowerCase()));
}
/** The writes one change sends: one per label added or taken off, one for the assign, one per assignee taken off, and one for the close. */
export function changeWrites(change) {
    return change.add.length + change.remove.length + (change.assign === undefined ? 0 : 1) + (change.unassign?.length ?? 0) + (change.close === undefined ? 0 : 1);
}
/** A session's push: the run's writes, closes sent. */
export const SESSION_PUSH = { writesPerRun: PUSH_WRITES_PER_RUN, closes: true };
/**
 * The push of `repo`: for each issue of it a task holds, by `ref: gh:<repo>#<n>`, the writes that make the issue
 * show the task's status, planned against `issues` as the host listed them now (open ones and those closed lately).
 * When a team task and an imported one hold the same issue, the team task speaks for it: the issue is its work. When
 * two or more active team tasks hold it, none does: the plan writes nothing to it and names them (SharedIssue); one
 * active team task speaks over finished ones (holders). The run sends at most `limits.writesPerRun` writes; the rest is deferred. Without `limits.closes` a closing change
 * is held instead, taking none of the run's writes. With `who` an open issue of a scheduled task with no assignee
 * is assigned (assigneeOf), and an open design issue with none to the design assignees (designAssigneesOf); without,
 * the plan assigns nobody. While `who`'s viewer is unread, the plan says where it
 * would count (wantsViewer), for the caller to read it and plan again. A login `who` refuses is never planned, so it takes none
 * of the run's writes and the changes behind it go out (T4581). A number the list left out that is one of `openPulls`,
 * the repository's open pull requests, is named as one, not as an issue gone from the list; an issue one of them closes
 * shows in review while its task is open or in progress (issueGoal, T3171). A status label is planned
 * under the name the tracker holds it by (`labelName`, the tracker's Labels.labelName), as the list gives it back
 * under that name: planned by its own name, a label the tracker renames would be added again on every run.
 */
export function planPush(repo, issues, tasks, limits = SESSION_PUSH, who, openPulls = NO_OPEN_PULLS, labelName = (label) => label) {
    const listed = new Map(issues.filter((issue) => issue.repo === repo).map((issue) => [issue.number, issue]));
    const planned = [];
    const closedActive = [];
    const keptOpen = [];
    const unlisted = [];
    const pulls = [];
    let unchanged = 0;
    let wantsViewer = false;
    const held = holders(repo, tasks);
    for (const [target, task] of [...held.speakers].sort(([a], [b]) => a - b).map(([number, holder]) => [{ repo, number }, holder])) {
        const issue = listed.get(target.number);
        if (issue === undefined) {
            // The list holds every open issue, so one it left out is closed (or gone): as a closed task wants it. An open
            // pull request is never on it: the push writes only issues, so it leaves that one as it is.
            if (issueGoal(task, { assigned: false, design: false }).open) {
                (openPulls.numbers.has(target.number) ? pulls : unlisted).push({ target, task: task.id, status: task.status });
            }
            else {
                unchanged += 1;
            }
            continue;
        }
        const plan = planIssue(target, task, { ...issue, closingPull: openPulls.closing.has(target.number) }, who, labelName);
        if (plan.kind === 'closed-active') {
            closedActive.push({ target, task: task.id, status: task.status, stateReason: issue.stateReason });
        }
        else if (plan.kind === 'kept-open') {
            wantsViewer ||= plan.wantsViewer;
            keptOpen.push({ target, task: task.id, status: task.status, why: plan.why });
            if (plan.change !== undefined) {
                planned.push(plan.change);
            }
        }
        else if (plan.kind === 'unchanged') {
            wantsViewer ||= plan.wantsViewer;
            unchanged += 1;
        }
        else {
            wantsViewer ||= plan.wantsViewer;
            planned.push(plan.change);
        }
    }
    const heldCloses = limits.closes ? [] : planned.filter((change) => change.close !== undefined);
    const sendable = limits.closes ? planned : planned.filter((change) => change.close === undefined);
    const { changes, deferred } = withinRun(sendable, limits.writesPerRun);
    const shared = [...held.shared].sort(([a], [b]) => a - b).map(([number, ids]) => ({ target: { repo, number }, tasks: ids }));
    return { repo, changes, deferred, heldCloses, unchanged, closedActive, keptOpen, unlisted, shared, openPulls: pulls, wantsViewer };
}
/** `goal` with its status label under the name the tracker holds it by. */
function heldGoal(goal, labelName) {
    return goal.open && goal.label !== undefined ? { ...goal, label: labelName(goal.label) } : goal;
}
/**
 * Why a finished task's close of the open `issue` is left, or undefined when the close is the task's to send. The
 * team's logins are its sessions' (from `github.owners`), the one the sync runs as, and the repository's owner account,
 * whom pushes before T4581 assigned; GitHub logins match whatever their case. A session two logins map to counts by its
 * first, as assigneeOf assigns it.
 */
function closeLeft(repo, issue, who) {
    if (issue.labels.includes(DESIGN_LABEL)) {
        return { kind: 'design' };
    }
    const viewer = who === undefined ? undefined : viewerLogin(who.viewer);
    const ours = [repo.slice(0, repo.indexOf('/')), ...(who?.logins.values() ?? []), ...(viewer === undefined ? [] : [viewer])];
    const team = new Set(ours.map((login) => login.toLowerCase()));
    const outside = issue.assignees.filter((login) => !team.has(login.toLowerCase()));
    return issue.assignees.length > 0 && outside.length === issue.assignees.length ? { kind: 'taken', assignees: outside } : undefined;
}
/** No open pull request read. */
export const NO_OPEN_PULLS = { numbers: new Set(), closing: new Set() };
/** The open pull requests of `pulls`: each one's number, and every issue any of them closes. */
export function openPullsOf(pulls) {
    return { numbers: new Set(pulls.map((pull) => pull.number)), closing: new Set(pulls.flatMap((pull) => pull.closes)) };
}
/** How an open design issue looks while its talk goes on: no status label, no session claiming it (issueGoal). */
const DESIGN_TALK = { open: true, label: undefined, claim: false };
/**
 * The push of the one issue `task` holds, planned against `issue` as the host has it now, the same way planPush plans
 * each issue of a repository: with `who` an open issue of a scheduled task with no assignee is assigned (assigneeOf),
 * an open design issue with none to the design assignees (designAssigneesOf), and without, nobody is. `wantsViewer` says the plan would change once `who`'s unread viewer is known
 * (PushPlan.wantsViewer). Its status label is planned under the name the tracker holds it by (`labelName`), as
 * `issue` carries it under that name.
 */
export function planIssue(target, task, issue, who, labelName = (label) => label) {
    const design = issue.labels.includes(DESIGN_LABEL);
    const releasing = who !== undefined && !design && releases(task);
    const unassign = releasing ? pushedAssignees(task.owner, issue, who) : [];
    // An unread viewer may be one of the assignees left: the push would take it off too once it is read.
    const unassignWantsViewer = releasing && who.viewer.kind === 'unread' && issue.assignees.length > unassign.length;
    const goal = heldGoal(issueGoal(task, { assigned: issue.assignees.length > unassign.length, design, closingPull: issue.closingPull === true }), labelName);
    if (issue.state === 'closed' && goal.open) {
        return { kind: 'closed-active' };
    }
    const kept = goal.open || issue.state === 'closed' ? undefined : closeLeft(target.repo, issue, who);
    if (kept?.kind === 'design') {
        // A design issue outlives the task that opened or answered it: its talk goes on, so it shows as design talk,
        // with the design assignees when no one is assigned, as it would under an active task (T7255).
        const assign = who !== undefined && issue.assignees.length === 0 ? designAssigneesOf(who) : undefined;
        const change = changeFor(target, task, issue, DESIGN_TALK, { assign, unassign: [] });
        return { kind: 'kept-open', why: kept, wantsViewer: false, ...(change === undefined ? {} : { change }) };
    }
    if (kept !== undefined) {
        return { kind: 'kept-open', why: kept, wantsViewer: who?.viewer.kind === 'unread' };
    }
    const unassigned = goal.open && who !== undefined && issue.assignees.length === 0;
    const assigns = unassigned && goal.claim;
    const sessionLogin = assigns ? assigneeOf(task.owner, who) : undefined;
    const assign = design ? (unassigned ? designAssigneesOf(who) : undefined) : sessionLogin === undefined ? undefined : [sessionLogin];
    const wantsViewer = (assigns && assign === undefined && who.viewer.kind === 'unread') || unassignWantsViewer;
    const change = changeFor(target, task, issue, goal, { assign, unassign });
    return change === undefined ? { kind: 'unchanged', wantsViewer } : { kind: 'change', change, wantsViewer };
}
/**
 * The push of the one issue `task` holds (planIssue) as a plan of its repository, for a write of one issue
 * (issues/reply.ts): its change alone, or nothing to send, with the issue's `wantsViewer`, so planAssigned picks its
 * assignee as it does for the repository push and applyPush sends it. A closed issue of an active task sends nothing.
 */
export function issuePushPlan(target, task, issue, who, labelName) {
    const plan = planIssue(target, task, issue, who, labelName);
    const none = { repo: target.repo, changes: [], deferred: [], heldCloses: [], unchanged: 0, closedActive: [], keptOpen: [], unlisted: [], shared: [], openPulls: [] };
    if (plan.kind === 'closed-active') {
        return { ...none, wantsViewer: false };
    }
    const change = plan.kind === 'change' || plan.kind === 'kept-open' ? plan.change : undefined;
    return change === undefined ? { ...none, unchanged: 1, wantsViewer: plan.wantsViewer } : { ...none, changes: [change], wantsViewer: plan.wantsViewer };
}
/** The holder of `target` as the push picks it (holders), or undefined when no task holds it. */
export function holderOf(target, tasks) {
    const held = holders(target.repo, tasks);
    const speaker = held.speakers.get(target.number);
    if (speaker !== undefined) {
        return { kind: 'speaker', task: speaker };
    }
    const shared = held.shared.get(target.number);
    return shared === undefined ? undefined : { kind: 'shared', tasks: shared };
}
/**
 * The tasks of `repo` (`owner/name`, lowercase) speaking for their issues, with the ids holding each issue no task
 * speaks for (holders): a push writes an issue from its speaker only, so two tasks holding one issue never write it
 * in turn, each undoing the other (T5289).
 */
export function issueSpeakers(repo, tasks) {
    return holders(repo, tasks);
}
/**
 * The tasks holding each issue number of `repo`: in `speakers`, the one task speaking for it, else the first one the
 * import added; in `shared`, the ids of an issue two or more active team tasks hold, which none speaks for.
 * A team task speaks when it is the only active one holding the issue: a finished task often keeps its ref, so a done
 * task beside its open follow-up never freezes the issue. With none active, an active imported task speaks, so a done
 * review task never takes a pull request from the task still working it (T5906); else the newest finished team task
 * speaks (the last word on the issue), so old finished tasks never name an issue SHARED on every push.
 */
function holders(repo, tasks) {
    const team = new Map();
    const imported = new Map();
    for (const task of tasks) {
        const target = heldIssue(task);
        if (target?.repo !== repo) {
            continue;
        }
        if (task.source !== GITHUB_SOURCE) {
            team.set(target.number, [...(team.get(target.number) ?? []), task]);
        }
        else if (!imported.has(target.number)) {
            imported.set(target.number, task);
        }
    }
    const speakers = new Map(imported);
    const shared = new Map();
    for (const [number, held] of team) {
        const byId = [...held].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
        const active = byId.filter((task) => ACTIVE_STATUSES.includes(task.status));
        const fromImport = imported.get(number);
        if (active.length === 0 && fromImport !== undefined && ACTIVE_STATUSES.includes(fromImport.status)) {
            continue;
        }
        speakers.delete(number);
        const speaker = active.length === 0 ? byId.at(-1) : active.length === 1 ? active[0] : undefined;
        if (speaker !== undefined) {
            speakers.set(number, speaker);
        }
        else {
            shared.set(number, active.map((task) => task.id));
        }
    }
    return { speakers, shared };
}
/** The issue a task holds by its ref, or undefined when its ref names none. */
export function heldIssue(task) {
    return parseRef(task.ref);
}
/**
 * The writes for one listed issue, or undefined when it already shows its task's status. A closing issue loses its
 * status labels too, so a closed issue never shows work as still going on. `assign`, set for an open issue with no
 * assignee, is the logins it gets; `unassign` the push's own assignees taken off an issue its task let go, closed or not.
 */
function changeFor(target, task, issue, goal, assignees) {
    const { assign, unassign } = assignees;
    const assigneeWrites = { ...(assign === undefined ? {} : { assign }), ...(unassign.length === 0 ? {} : { unassign }) };
    const statusLabels = issue.labels.filter((label) => label.startsWith(STATUS_LABEL_PREFIX));
    if (!goal.open) {
        if (issue.state === 'closed') {
            return unassign.length === 0 ? undefined : { target, task: task.id, status: task.status, add: [], remove: [], close: undefined, unassign };
        }
        return { target, task: task.id, status: task.status, add: [], remove: statusLabels, close: goal.reason, ...assigneeWrites };
    }
    const wanted = goal.label === undefined ? [] : [goal.label];
    const add = wanted.filter((label) => !statusLabels.includes(label));
    const remove = statusLabels.filter((label) => !wanted.includes(label));
    if (add.length === 0 && remove.length === 0 && assign === undefined && unassign.length === 0) {
        return undefined;
    }
    return { target, task: task.id, status: task.status, add, remove, close: undefined, ...assigneeWrites };
}
/** The whole changes that fit in one run's writes, in order, and the rest. A change is never split across runs. */
function withinRun(planned, writesPerRun) {
    const changes = [];
    const deferred = [];
    let writes = 0;
    for (const change of planned) {
        const cost = changeWrites(change);
        if (deferred.length === 0 && writes + cost <= writesPerRun) {
            changes.push(change);
            writes += cost;
        }
        else {
            deferred.push(change);
        }
    }
    return { changes, deferred };
}
/** One change on one line: CLOSE, LABEL or, for assignees alone, ASSIGN; the issue, its task and status, then each write. */
export function changeLine(change) {
    const writes = [
        ...(change.close === undefined ? [] : [`close as ${change.close}`]),
        ...change.add.map((label) => `add ${label}`),
        ...change.remove.map((label) => `take off ${label}`),
        ...(change.assign === undefined ? [] : [`assign ${change.assign.join(', ')}`]),
        ...(change.unassign ?? []).map((login) => `unassign ${login}`),
    ];
    return `${changeTag(change)} ${targetText(change.target)} ${change.task} ${change.status}: ${writes.join(', ')}`;
}
/** The word a change's line starts with. */
function changeTag(change) {
    if (change.close !== undefined) {
        return 'CLOSE';
    }
    return change.add.length === 0 && change.remove.length === 0 ? 'ASSIGN' : 'LABEL';
}
