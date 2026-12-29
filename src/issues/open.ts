import { postLine } from '../outside-text/post-text.ts';
import { targetText, type HostAccess, type IssueDraft, type IssueStore, type IssueTarget, type Labels } from './host.ts';

/**
 * Opens one issue through `host`, one line said for each step: ACCESS, then OPENED with the new issue and its title,
 * or FAILED with the reason. Each label must already be one of the repository's, read before the open, since a host
 * may make a label it is handed that it lacks (GitHub does), so a typo never makes a new one; the labels go by the
 * names the tracker holds them under. The gate passed the title and the body; the caller has checked each label
 * name. The issue it opened, or undefined when none did.
 */
export async function openIssue(host: HostAccess & IssueStore & Labels, draft: IssueDraft, say: (line: string) => void): Promise<IssueTarget | undefined> {
  const { repo } = draft;
  const reach = await host.reach(repo, 'open');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${repo}: ${reach.reason}; nothing was opened`);
    return undefined;
  }
  say(`ACCESS ${reach.access}`);
  const labels = draft.labels.map((label) => host.labelName(label));
  for (const label of labels) {
    const found = await host.labelExists(repo, label);
    if (found.kind === 'failed') {
      say(`FAILED ${repo}: ${found.reason}; nothing was opened`);
      return undefined;
    }
    if (found.kind !== 'found') {
      say(`FAILED ${repo}: it has no label ${JSON.stringify(label)}; make it there first, as opening with it here would make a new one; nothing was opened`);
      return undefined;
    }
  }
  const opened = await host.open({ ...draft, labels });
  if (opened.kind === 'failed') {
    say(`FAILED ${repo}: ${opened.reason}`);
    return undefined;
  }
  say(`OPENED ${targetText(opened.target)}: ${postLine(draft.title)}`);
  return opened.target;
}
