import { matchesText, stampIn } from "../outside-text/gateway.js";
/**
 * The writer of `post`. On an account of ours these read as this team's own: its stamp; one naming no team, written
 * before stamps named one; an unstamped text while the team stamps nothing; and an empty one, such as an approval with
 * no words, which carries no stamp whoever gave it.
 */
export function postWriter(post, at) {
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
export function writerText(post) {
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
