import type { HostPost } from '../issues/post.ts';
import { matchesText, stampIn } from '../outside-text/gateway.ts';
import type { OurLogins } from './trust.ts';

/**
 * Who wrote a post, as far as its account and its stamp (core/stamp.ts) tell (#3673). One account may post for a person
 * and for the sessions of several teams, so the account alone cannot say which of them wrote.
 *
 * The stamp is plain text anyone can paste, so it never adds trust: it is read only on an account of ours, where it
 * can only take the person's authority away from a text a session wrote.
 */
export type PostWriter =
  /** An account that is not ours, whatever stamp its text carries. */
  | { readonly kind: 'outside' }
  /** This team's own post, or one that cannot be told from it. */
  | { readonly kind: 'own' }
  /** A session of another team, posting through an account of ours. */
  | { readonly kind: 'team'; readonly team: string }
  /** No stamp on an account of ours: a person's words. */
  | { readonly kind: 'person' };

/** What reading a stamp takes: this team's name, and whether it stamps its own posts. */
export interface StampReading {
  readonly team: string;
  readonly stamped: boolean;
}

/** The logins that are ours: the team's users' and the one the key acts as, undefined while unknown. */
export interface OurAccounts {
  readonly ours: OurLogins;
  readonly self: string | undefined;
}

/**
 * The writer of `post`. On an account of ours these read as this team's own: its stamp; one naming no team, written
 * before stamps named one; an unstamped text while the team stamps nothing; and an empty one, such as an approval with
 * no words, which carries no stamp whoever gave it.
 */
export function postWriter(post: Pick<HostPost, 'author' | 'text'>, at: OurAccounts & StampReading): PostWriter {
  const author = post.author.toLowerCase();
  if (!at.ours.has(author) && author !== at.self?.toLowerCase()) {
    return { kind: 'outside' };
  }
  const stamp = stampIn(post.text);
  if (stamp.kind === 'stamped') {
    return stamp.team === undefined || stamp.team === at.team ? { kind: 'own' } : { kind: 'team', team: stamp.team };
  }
  return at.stamped && matchesText(post.text, /\S/u) ? { kind: 'person' } : { kind: 'own' };
}

/** The writer as an inbox line names it: the account, and on an account of ours who used it. */
export function writerText(post: { readonly author: string; readonly writer: PostWriter }): string {
  const account = post.author === '' ? 'a deleted account' : post.author;
  switch (post.writer.kind) {
    case 'team':
      return `a session of team ${post.writer.team} as ${account}`;
    case 'person':
      return `${account} (a person: no teamrig stamp)`;
    case 'outside':
    case 'own':
      return account;
  }
}
