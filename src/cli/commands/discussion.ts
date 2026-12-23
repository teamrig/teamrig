import { openDiscussion } from '../../issues/discussion.ts';
import { issueShape } from '../../sync/migrate.ts';
import { onePositional, requiredFlag, type ParsedArgs } from '../args.ts';
import { bodyFileOf } from '../body-file.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { checkedPost, checkedRepo, hostsAfter } from './team-repo.ts';

/**
 * `<owner/name> --category <name> --title <text> --body-file <path>` (T7756): opens one discussion on one of the team's
 * repositories through its tracker (issues/discussion.ts). Its title and body have the shape of a new issue's and pass the
 * checks of a reply, as both open a conversation. The category is the repository's own, by its name in any case. There is no thread to have read, so
 * the stale-write gate has no part here, and no task is added. Refused (exit 2), with nothing written, for a text that
 * may not be posted, a repository not the team's, discussions turned off or a category that is not there. Exit 1 when
 * the open failed, else 0.
 */
export async function discussionCreate(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const repo = onePositional(args, 'repository');
  const category = requiredFlag(args.flags, 'category').trim();
  const checked = await checkedRepo(args, runtime, repo);
  const body = await bodyFileOf(requiredFlag(args.flags, 'body-file'), runtime, checked.config);
  const text = issueShape('the new discussion', requiredFlag(args.flags, 'title'), body);
  if (!text.ok) {
    throw new RefusedError(text.error);
  }
  const title = checkedPost(checked, { subject: '--title', kind: 'comment', text: text.value.title });
  const described = checkedPost(checked, { subject: '--body-file', kind: 'comment', text: text.value.body });
  const hosts = await hostsAfter(checked, runtime, [title, described]);
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const end = await openDiscussion(hosts.tracker, { repo, category, title: title.text, body: described.text }, (line) => runtime.out.stdout(line));
  if (end.kind === 'refused') {
    throw new RefusedError(`${end.reason}; nothing was opened`);
  }
  return end.kind === 'opened' ? EXIT.ok : EXIT.failed;
}
