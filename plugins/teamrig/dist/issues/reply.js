import { matchesText } from "../outside-text/gateway.js";
import { DESIGN_LABEL } from "./design-label.js";
import { targetText } from "./host.js";
import { sameText } from "../outside-text/outside-text.js";
import { rewrittenPost } from "../outside-text/post-gate.js";
import { applyPush } from "./push-apply.js";
import { planAssigned, viewerOf } from "./push-assignees.js";
import { issuePushPlan, planIssue, pushAssignees, STATUS_LABEL_PREFIX, VIEWER_UNREAD } from "./status-push.js";
/** The body of the follow-up of `target`: what its writer gave, which may be nothing, then the issue it was split from. */
export function followupBody(given, target) {
    return `${given}\n\nSplit from #${target.number}.`.trim();
}
/** The comment of a reply that opened the follow-up `number`. */
export function commentNaming(comment, number) {
    return `${comment.trimEnd()}\n\nFollow-up: #${number}`;
}
/**
 * Reads, writing nothing, what the reply needs: the host reached, the issue (an issue, not a pull request), the pull
 * request (open and one), and each login to assign (one the repository may assign). Run before the register is set,
 * so a reply that cannot be sent changes nothing anywhere.
 */
export async function checkReply(host, write, say) {
    const { target } = write;
    const reach = await host.reach(target.repo, 'write');
    if (reach.kind === 'unreachable') {
        return { kind: 'refused', reason: reach.reason };
    }
    say(`ACCESS ${reach.access}`);
    const issue = await threadOf(host, target, undefined);
    if (issue.kind === 'refused') {
        return issue;
    }
    // A pull request carries no status of its own (its issue does), but it is never left bare: labels before words.
    if (issue.thread.pull && write.pull !== undefined) {
        return { kind: 'refused', reason: `${targetText(target)} is a pull request: --pr names the pull request that answers an issue, so reply on that issue` };
    }
    if (issue.thread.pull && issue.thread.labels.length === 0) {
        return { kind: 'refused', reason: `${targetText(target)} has no labels: label it first (teamrig issue label ${targetText(target)} --add <type,area>)` };
    }
    let pull;
    if (write.pull !== undefined) {
        const answering = { repo: target.repo, number: write.pull };
        const read = await threadOf(host, answering, true);
        if (read.kind === 'refused') {
            return read;
        }
        if (read.thread.state !== 'open') {
            return { kind: 'refused', reason: `${targetText(answering)} is closed: name the open pull request that answers ${targetText(target)}` };
        }
        pull = { target: answering, thread: read.thread };
    }
    const logins = [];
    for (const login of write.assign) {
        const found = await host.assigneeExists(target.repo, login);
        if (found.kind === 'failed') {
            return { kind: 'refused', reason: found.reason };
        }
        if (found.kind === 'missing') {
            return { kind: 'refused', reason: `${login} may not be assigned in ${target.repo} (not a person with access to it)` };
        }
        logins.push(found.login);
    }
    return { kind: 'read', reads: { issue: issue.thread, pull, logins } };
}
/** One read of `target`, refused when the host has none or it is not of the kind `pull` names (either, when undefined). */
async function threadOf(host, target, pull) {
    const shown = targetText(target);
    const read = await host.thread(target);
    if (read.kind === 'failed') {
        return { kind: 'refused', reason: read.reason };
    }
    if (read.kind === 'missing') {
        return { kind: 'refused', reason: `${shown} is no issue or pull request the access can see` };
    }
    if (pull === true && !read.thread.pull) {
        return { kind: 'refused', reason: `${shown} is an issue, not a pull request: --pr names the pull request that answers it` };
    }
    return read;
}
/**
 * Sends the reply, the comment last: the issue's status from `task` (the push's plan, applyPush's lines), the
 * assignees, the pull request's link (a closing line added to its body when it has none) and the issue's labels on
 * it, the follow-up issue, then the comment, which names the follow-up. The first failure stops it, saying what was
 * done, and the comment is not posted: a thread may show its state before its words, never words ahead of its state.
 * `task` is the one holding an issue; a pull request has none, its labels checked by checkReply. `gate` checks the
 * follow-up's title and body before the first write, so a refused one leaves nothing done, and what is only whole
 * here: the comment once it names the follow-up, and the closing line. True when every step was done.
 */
export async function sendReply(host, gate, write, reads, task, logins, say) {
    const { target } = write;
    const shown = targetText(target);
    const done = [];
    const failed = (reason) => {
        say(`FAILED ${shown}: ${reason}${done.length === 0 ? '' : `; it already ${done.join(', ')}`}; the comment was not posted`);
        return false;
    };
    const followup = write.followup === undefined ? undefined : followupDraft(gate, target, write.followup);
    if (followup?.kind === 'refused') {
        return failed(followup.reason);
    }
    if (task !== undefined) {
        // A reply naming its pull request makes that pull request close the issue (linkPull), so the issue shows in review
        // as the repository push shows it (T3171). Without --pr the reply reads no pull request, and the next push adds it.
        const issue = { ...reads.issue, closingPull: reads.pull !== undefined };
        if (planIssue(target, task, issue).kind === 'closed-active') {
            return failed(`${shown} is closed while ${task.id} is ${task.status}: reopen it, or end the task, before replying`);
        }
        // Assigned as the repository push assigns (T4581): a login the repository may not take is passed over. The status
        // label is planned under the tracker's name for it, as the repository push plans it.
        const planned = await planAssigned(host, target.repo, (who) => issuePushPlan(target, task, issue, who, (label) => host.labelName(label)), pushAssignees(logins, VIEWER_UNREAD), () => viewerOf(host, target.repo, say), say);
        if (planned.kind === 'failed') {
            return failed(planned.reason);
        }
        if (planned.plan.changes.length > 0) {
            const pushed = await applyPush(host, gate, planned.plan, say);
            // A held change adds a label the repository lacks; the status labels are made, so only a person's edit gets here.
            if (pushed.failed !== undefined || pushed.held > 0) {
                return failed(pushed.failed ?? `its status label is missing from ${target.repo}`);
            }
            done.push(`shows ${task.status}`);
        }
    }
    const toAssign = reads.logins.filter((login) => !reads.issue.assignees.some((now) => now.toLowerCase() === login.toLowerCase()));
    if (toAssign.length > 0) {
        const assigned = await host.assign(target, toAssign);
        if (assigned.kind === 'failed') {
            return failed(assigned.reason);
        }
        say(`ASSIGNED ${shown}: ${toAssign.join(', ')}`);
        done.push(`assigned ${toAssign.join(', ')}`);
    }
    if (write.pull !== undefined && reads.pull !== undefined) {
        const answering = targetText({ repo: target.repo, number: write.pull });
        if (targetText(reads.pull.target) !== answering) {
            return failed(`${targetText(reads.pull.target)} was read, not ${answering}, so nothing is written back to either`);
        }
        const linked = await linkPull(host, gate, target, reads.issue, reads.pull, say);
        if (linked.kind === 'failed') {
            return failed(linked.reason);
        }
        done.push(...linked.done);
    }
    let comment = write.body;
    if (followup !== undefined) {
        const opened = await host.open(followup.draft);
        if (opened.kind === 'failed') {
            return failed(opened.reason);
        }
        say(`OPENED ${targetText(opened.target)}: the follow-up of ${shown}`);
        done.push(`opened the follow-up #${opened.target.number}`);
        comment = commentNaming(comment, opened.target.number);
    }
    const gated = gate({ subject: 'the comment', kind: 'comment', text: comment });
    if (gated.kind === 'refused') {
        return failed(gated.reason);
    }
    const commented = await host.comment(target, gated.text);
    if (commented.kind === 'failed') {
        return failed(commented.reason);
    }
    say(`COMMENTED ${shown}`);
    return true;
}
function followupDraft(gate, target, followup) {
    const title = gate({ subject: "the follow-up's title", kind: 'issue', text: followup.title });
    if (title.kind === 'refused') {
        return { kind: 'refused', reason: title.reason };
    }
    const body = gate({ subject: "the follow-up's body", kind: 'issue', text: followup.body });
    if (body.kind === 'refused') {
        return { kind: 'refused', reason: body.reason };
    }
    return { kind: 'draft', draft: { repo: target.repo, title: title.text, body: body.text, labels: [] } };
}
/**
 * Links `pull` to the issue: a closing line added to its body when no line there closes the issue (the host links a
 * pull request to the issues its body closes), and the issue's own labels it lacks added, but for the status and
 * design labels, which are the issue's alone.
 */
async function linkPull(host, gate, target, issue, pull, say) {
    const shown = targetText(pull.target);
    const done = [];
    if (!closesIssue(pull.thread.body, target)) {
        const closed = await addClosingLine(host, gate, target, pull);
        if (closed.kind === 'failed') {
            return closed;
        }
        say(`LINKED ${shown}: its body now closes #${target.number}`);
        done.push(`linked ${shown}`);
    }
    const labels = issue.labels.filter((label) => !label.startsWith(STATUS_LABEL_PREFIX) && label !== DESIGN_LABEL && !pull.thread.labels.includes(label));
    if (labels.length > 0) {
        const added = await host.addLabels(pull.target, labels);
        if (added.kind === 'failed') {
            return { kind: 'failed', reason: added.reason };
        }
        say(`LABELED ${shown}: ${labels.map((label) => JSON.stringify(label)).join(', ')}`);
        done.push(`labelled ${shown}`);
    }
    return { kind: 'done', done };
}
/**
 * Writes the body of `pull` back with a line that closes `target`. Only that line is checked: the rest is its author's,
 * posted already, and is put back as it was. The body is read again first, as the write replaces all of it and would
 * undo an edit made since the first read; the stale guard reads a thread once per run, so it does not see such an edit.
 */
async function addClosingLine(host, gate, target, pull) {
    const shown = targetText(pull.target);
    const line = `Closes #${target.number}`;
    const gated = gate({ subject: 'the closing line', kind: 'note', text: line });
    if (gated.kind === 'refused') {
        return { kind: 'failed', reason: gated.reason };
    }
    const now = await threadOf(host, pull.target, true);
    if (now.kind === 'refused') {
        return { kind: 'failed', reason: now.reason };
    }
    if (!sameText(now.thread.body, pull.thread.body)) {
        return { kind: 'failed', reason: `the body of ${shown} changed since it was read: run teamrig issue read ${shown}, then reply again` };
    }
    return host.editBody(pull.target, rewrittenPost(now.thread.body, gated.text));
}
/**
 * Whether `body` closes `target` the way GitHub reads a closing keyword: close, fix or resolve in any of their forms,
 * an optional colon, then `#n` or `owner/name#n` (a URL to the issue too), the number whole.
 */
export function closesIssue(body, target) {
    const repo = target.repo.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
    const named = `(?:#|${repo}#|https://github\\.com/${repo}/issues/)${target.number}(?![0-9])`;
    return matchesText(body, new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+${named}`, 'iu'));
}
