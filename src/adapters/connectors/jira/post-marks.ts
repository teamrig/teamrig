import type { IssueComment, PostMark, PostMarks } from '../../../plugin-api/index.ts';

/** An app's account kind, as the tracker's comments name it (tracker.ts accountKind): its posts are no one's answer and no one's ask. */
const BOT = 'Bot';

/**
 * Jira's marking of a post for the response clock (feature `tracker.clocks`). Jira names no tie between a commenter
 * and the project, so a post is the team's only by its author's account id: one of `team`, the accounts the core
 * counts as the team's (the list's people: the signed-in account and `connectors.jira.people`), or of `people`, the
 * ids that key names, so a list read without a scope still knows them. An app's post is none; any other is an
 * outsider's. Account ids are matched without case, as `team` holds them in lowercase.
 */
export function markJiraPost(post: IssueComment, team: ReadonlySet<string>, people: ReadonlySet<string>): PostMark {
  if (post.authorKind === BOT) {
    return 'none';
  }
  const id = post.login.toLowerCase();
  return id !== '' && (team.has(id) || people.has(id)) ? 'ours' : 'theirs';
}

/** Jira's post marks, as its tracker gives them, with the account ids of `connectors.jira.people` bound. */
export function jiraPostMarks(people: readonly string[]): PostMarks {
  const named: ReadonlySet<string> = new Set(people.map((id) => id.toLowerCase()));
  return { markPost: (post, team) => markJiraPost(post, team, named) };
}
