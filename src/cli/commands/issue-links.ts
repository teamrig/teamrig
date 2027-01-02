import { KIT_NAME } from '../../core/home.ts';
import type { IssueLinks, LinkEnd } from '../../issues/host.ts';
import { changedIssues, planLinks, taskTree, type LinkPlan, type LinkWrite } from '../../issues/links.ts';
import type { Task } from '../../register/fold.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { taskIdOf } from '../inputs.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamRegister } from '../team-register.ts';
import { shown } from './issue-sync-lines.ts';
import { listedTracker } from './listed-tracker.ts';

/**
 * `issue links [--repo <owner/name>] [--task <id>] [--yes]`: puts the task tree on
 * the GitHub issues of the team's `github.repos`. Between two tasks mirrored in one repository (issues/links.ts),
 * a feature's parts (the tasks it is planned after)
 * make it blocked by each and, with one feature, its sub-issue; any other `after` edge or a task wait makes the later
 * task blocked by the earlier one only. Without `--yes` it reads the links GitHub has and prints what it would change,
 * writing nothing; with it, it changes them, one call each. A link GitHub refuses alone (it would close a loop of
 * links) is skipped and named, and the rest are changed; any other failure stops the repository, so a rerun reads
 * again and changes only what is still left. The one link taken off is a sub-issue under a task that is not a feature
 * and only planned after it (T3155); any other a person set on GitHub stays. `--task` limits the run to the links of
 * that task and the parts under it, so one goal can be linked without the rest of the register. The task list is only
 * read. Exit 1 when a repository could not be read or a link not changed.
 */
export async function issueLinks(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const write = args.switches.has('yes');
  const taskText = args.flags.get('task');
  const root = taskText === undefined ? undefined : taskIdOf(taskText);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const say = (line: string): void => runtime.out.stdout(line);
  const listed = await listedTracker(runtime, kit.paths.team, config, 'link', args.flags.get('repo'));
  if (listed.kind === 'off') {
    say(listed.line);
    return EXIT.ok;
  }
  const tasks = (await teamRegister(runtime, kit.paths, config).snapshot()).state.tasks;
  const within = root === undefined ? undefined : treeOf(tasks, root, kit.paths.team);
  if (within !== undefined) {
    say(`TREE ${root}: ${within.size} task(s), it and the parts under it; no other task's links are planned`);
  }
  const host = listed.tracker;
  const told = new Set<string>();
  let failed = false;
  let added = 0;
  for (const repo of listed.repos) {
    const reach = await host.reach(repo, write ? 'write' : 'read');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${repo}: ${reach.reason}`);
      failed = true;
      continue;
    }
    if (!told.has(reach.scope)) {
      told.add(reach.scope);
      say(`ACCESS ${reach.access}`);
    }
    const read = await host.links(repo);
    if (read.kind === 'failed') {
      say(`FAILED ${repo}: ${read.reason}`);
      failed = true;
      continue;
    }
    read.notes.forEach((note) => say(`NOTE ${repo}: ${note}`));
    const plan = planLinks(tasks, repo, read.issues, within);
    [...planLines(repo, plan), ...shown(plan.writes.map(linkLine))].forEach(say);
    if (write) {
      const end = await addLinks(host, plan.writes, say);
      added += end.added;
      if (end.failure !== undefined) {
        say(`FAILED ${repo}: ${end.added} of ${plan.writes.length} link(s) added, then: ${end.failure}; a rerun adds the rest`);
        failed = true;
      }
      if (end.skipped > 0) {
        say(`SKIPPED ${repo}: ${end.skipped} link(s) GitHub refuses; fix the task order or the links on GitHub, then rerun`);
        failed = true;
      }
      // Not a failure: a rerun cannot take them off either, so the exit stays as the rest of the run left it.
      if (end.byHand > 0) {
        say(`LEFT ${repo}: ${end.byHand} sub-issue(s) to take off by hand; ${host.name} cannot take one off`);
      }
    }
  }
  say(write ? `WROTE ${added} link(s) on GitHub; the task list was only read` : `PREVIEW nothing was written; ${KIT_NAME} issue links${scopeWords(args)} --yes adds the links above`);
  return failed ? EXIT.failed : EXIT.ok;
}

/** The tree of `root`, refused when the register has no such task: an empty tree would read as nothing left to link. */
function treeOf(tasks: ReadonlyMap<string, Task>, root: string, team: string): ReadonlySet<string> {
  if (!tasks.has(root)) {
    throw new RefusedError(`team ${team}'s register has no ${root}`);
  }
  return taskTree(tasks, root);
}

/** The limits the preview was read with, so the `--yes` line it prints never changes more than it showed. */
function scopeWords(args: ParsedArgs): string {
  return ['repo', 'task']
    .map((name) => {
      const value = args.flags.get(name);
      return value === undefined ? '' : ` --${name} ${value}`;
    })
    .join('');
}

/**
 * What changing a repository's links came to: the changes made, those GitHub refused alone, the take-offs a tracker
 * without one leaves to a person, and the failure that stopped it.
 */
export interface LinksAdded {
  readonly added: number;
  readonly skipped: number;
  readonly byHand: number;
  readonly failure: string | undefined;
}

/**
 * Makes each change in turn. A link GitHub refuses on its own (a loop of links) is printed SKIPPED and the next one is
 * tried; any other failure stops the repository, since a refused token or a rate limit would refuse the rest too. A
 * take-off the tracker cannot make is printed SKIPPED, counted apart and passed over.
 */
export async function addLinks(host: IssueLinks, writes: readonly LinkWrite[], say: (line: string) => void): Promise<LinksAdded> {
  let added = 0;
  let skipped = 0;
  let byHand = 0;
  for (const link of writes) {
    const end = await linkEnd(host, link);
    if (end === undefined) {
      say(`SKIPPED ${linkLine(link)}: this tracker cannot take a sub-issue off; take it off there by hand`);
      byHand += 1;
      continue;
    }
    if (end.kind === 'failed') {
      return { added, skipped, byHand, failure: end.reason };
    }
    if (end.kind === 'refused') {
      say(`SKIPPED ${linkLine(link)}: ${end.reason}`);
      skipped += 1;
      continue;
    }
    added += 1;
  }
  return { added, skipped, byHand, failure: undefined };
}

/** The host call that makes one change of the plan; undefined for a take-off the tracker has no call for. */
function linkEnd(host: IssueLinks, link: LinkWrite): Promise<LinkEnd> | undefined {
  switch (link.kind) {
    case 'sub-issue':
      return host.addSubIssue(link.parent, link.childId);
    case 'sub-issue-remove':
      return host.removeSubIssue?.(link.parent, link.childId);
    case 'blocked-by':
      return host.addBlockedBy(link.target, link.blockerId);
  }
}

/** A repository's counts: the issues and links to change, those already there, and each kind of edge left as it is. */
function planLines(repo: string, plan: LinkPlan): string[] {
  const left = [
    ...(plan.otherParent > 0 ? [`${plan.otherParent} part(s) under another parent on GitHub get only their blocker`] : []),
    ...(plan.manyWholes > 0 ? [`${plan.manyWholes} edge(s) to a part of several wholes get only a blocker`] : []),
    ...(plan.otherRepo > 0 ? [`${plan.otherRepo} edge(s) to another repository are left for a person`] : []),
    ...(plan.missing > 0 ? [`${plan.missing} edge(s) name an issue the read did not have`] : []),
  ];
  const removes = plan.writes.filter((write) => write.kind === 'sub-issue-remove').length;
  const off = removes > 0 ? `, ${removes} sub-issue(s) of a task only planned after them to take off` : '';
  return [
    `REPO ${repo}: ${changedIssues(plan)} issue(s) to change, ${plan.writes.length - removes} link(s) to add${off}, ${plan.present} already there`,
    ...(left.length === 0 ? [] : [`LEFT ${repo}: ${left.join('; ')}`]),
  ];
}

/** One link on one line, by issue numbers only. */
function linkLine(link: LinkWrite): string {
  switch (link.kind) {
    case 'sub-issue':
      return `SUB-ISSUE #${link.child.number} under #${link.parent.number}`;
    case 'sub-issue-remove':
      return `TAKE-OFF #${link.child.number} from under #${link.parent.number}: only planned after it, not its part`;
    case 'blocked-by':
      return `BLOCKED-BY #${link.target.number} by #${link.blocker.number}`;
  }
}
