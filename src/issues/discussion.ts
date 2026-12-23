import { plainLine } from '../core/printable.ts';
import type { Discussable, DiscussionDraft, HostAccess, HostDiscussion } from './host.ts';

/**
 * Opens one discussion through `host`, one line said for each step: ACCESS, then OPENED with its page and title, or
 * FAILED with the reason. A refusal wrote nothing and says no line of its own: its reason is the caller's to give. The
 * caller has checked the title and the body.
 */
export async function openDiscussion(host: HostAccess & Discussable, draft: DiscussionDraft, say: (line: string) => void): Promise<HostDiscussion> {
  const { discussions } = host;
  if (discussions === undefined) {
    return { kind: 'refused', reason: `${host.name} has no discussions` };
  }
  const { repo } = draft;
  const reach = await host.reach(repo, 'write');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${repo}: ${reach.reason}; nothing was opened`);
    return { kind: 'failed', reason: reach.reason };
  }
  say(`ACCESS ${reach.access}`);
  const end = await discussions.openDiscussion(draft);
  if (end.kind === 'opened') {
    say(`OPENED ${end.url}: ${plainLine(draft.title)}`);
  } else if (end.kind === 'failed') {
    say(`FAILED ${repo}: ${end.reason}`);
  }
  return end;
}
