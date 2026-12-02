import type { IssueFieldsConfig } from '../config/types.ts';
import type { Task } from '../register/fold.ts';
import { issueTypeFor } from './field-push.ts';
import { issueTypesOf } from './fields.ts';
import type { Assignees, IssueTarget, StatusFields } from './host.ts';
import { planAssigned, viewerOf } from './push-assignees.ts';
import { issuePushPlan, pushAssignees, VIEWER_UNREAD, type PushAssignees } from './status-push.ts';

/** What a newly opened issue is assigned and typed from: the team's assignees and its issue fields settings. */
export interface AtCreateSetup {
  readonly assignees: Pick<PushAssignees, 'logins' | 'design'>;
  readonly fields: IssueFieldsConfig;
}

/** A tracker a new issue is assigned and typed on. */
export type AtCreateHost = Assignees & StatusFields;

/**
 * Assigns and types an issue just opened for `task`, labelled `labels` (T3349), so it shows who took it and what it is
 * from its first minute instead of at the next status or field push, which run only when a team turns them on. Each
 * picks exactly what that push would (issuePushPlan with planAssigned; issueTypeFor), so the push later finds nothing
 * to change: the assignee only for a scheduled task or a design issue, the type only while `github.fields.push` is on
 * and the tracker has fields. Every line names `which` (the task and its issue). A failure stops nothing: the issue is
 * open and its ref set, and the push sets it later.
 */
export async function settleNewIssue(host: AtCreateHost, target: IssueTarget, task: Task, labels: readonly string[], setup: AtCreateSetup, which: string, say: (line: string) => void): Promise<void> {
  await assignNew(host, target, task, labels, setup.assignees, which, say);
  await typeNew(host, target, task, labels, setup.fields, which, say);
}

async function assignNew(host: Assignees, target: IssueTarget, task: Task, labels: readonly string[], assignees: AtCreateSetup['assignees'], which: string, say: (line: string) => void): Promise<void> {
  const start = pushAssignees(assignees.logins, VIEWER_UNREAD, assignees.design);
  const planned = await planAssigned(host, target.repo, (who) => issuePushPlan(target, task, { state: 'open', labels, assignees: [] }, who), start, () => viewerOf(host, target.repo, say), say);
  if (planned.kind === 'failed') {
    say(`UNASSIGNED ${which}: ${planned.reason}; the status push assigns it later`);
    return;
  }
  const logins = planned.plan.changes[0]?.assign;
  if (logins === undefined) {
    return;
  }
  const assigned = await host.assign(target, logins);
  say(assigned.kind === 'failed' ? `UNASSIGNED ${which}: ${assigned.reason}; the status push assigns it later` : `ASSIGNED ${which} to ${logins.join(', ')}`);
}

async function typeNew(host: StatusFields, target: IssueTarget, task: Task, labels: readonly string[], config: IssueFieldsConfig, which: string, say: (line: string) => void): Promise<void> {
  const { fields } = host;
  if (!config.push || fields === undefined) {
    return;
  }
  const read = await issueTypesOf(fields, target.repo);
  if (read.kind === 'failed') {
    say(`UNTYPED ${which}: ${read.reason}; the field push types it later`);
    return;
  }
  const picked = issueTypeFor(task, labels, config, read.types, target.repo);
  picked.notes.forEach((note) => say(`NOTE ${target.repo}: ${note}`));
  if (picked.type === undefined) {
    return;
  }
  const typed = await fields.setType(target, picked.type);
  say(typed.kind === 'failed' ? `UNTYPED ${which}: ${typed.reason}; the field push types it later` : `TYPED ${which} as ${picked.type}`);
}
