/**
 * The issue host port: where a team's issues and pull requests live, behind names that hold for any host. teamrig
 * writes to a host only through this port, split by kind (Tracker, CodeHost) into small capabilities, and each host
 * (GitHub is the only one so far, src/adapters/connectors/github/host.ts, and it is both kinds) is an adapter that keeps its own access
 * rules. A repository reaches a host only when the team config lists it there.
 */
/** `owner/name#number`, as a command takes and prints it: a name is never `.` or `..` alone. */
const TARGET_TEXT = /^([A-Za-z0-9-]+\/(?!\.\.?#)[A-Za-z0-9_.-]+)#([1-9][0-9]{0,9})$/u;
/** The issue or pull request `text` names as `owner/name#number`, or undefined when it names none. */
export function parseIssueTarget(text) {
    const match = TARGET_TEXT.exec(text.trim());
    const repo = match?.[1];
    const number = match?.[2];
    return repo === undefined || number === undefined ? undefined : { repo: repo.toLowerCase(), number: Number(number) };
}
/** `owner/name#number`. */
export function targetText(target) {
    return `${target.repo}#${target.number}`;
}
/**
 * An issue's page on GitHub, built from its repository and number. Every address teamrig keeps or serves for an
 * issue is this one, never the string GitHub's API sent: that string is outside text, and a kept field is served
 * as the team's own. The sync writes it as a closed issue's evidence, and the GitHub connector serves it as a ref's
 * page, so it sits beside the issue ref both read.
 */
export function issuePage(repo, number) {
    return `https://github.com/${repo}/issues/${number}`;
}
/** Why an issue was closed, as the host shows it: done, not to be done, or a duplicate of another. */
export const CLOSE_REASONS = ['completed', 'not-planned', 'duplicate'];
/**
 * The most issues one search gives of each kind it asks for: one page per kind, so a search of a large tracker stays
 * bounded (a search of both kinds gives up to twice this).
 */
export const SEARCH_PAGE = 30;
/** The host whose list is `github.repos`: the one a command that works through that list reaches. */
export const GITHUB_REPOS_HOST = 'github';
/** The host whose config list names `repo`, or undefined when none does. */
export function hostKindOf(repo, lists) {
    return lists.github.repos.includes(repo) ? GITHUB_REPOS_HOST : undefined;
}
/**
 * The `owner/name` a git remote's URL ends on (`https://<host>/owner/name.git`, `git@<host>:owner/name`,
 * `ssh://git@<host>/owner/name`), lower case, as hostKindOf takes it; undefined when it ends on no two names.
 */
export function repoPathOf(url) {
    const match = /[/:]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/u.exec(url.trim());
    const [, owner, name] = match ?? [];
    return owner === undefined || name === undefined ? undefined : `${owner}/${name}`.toLowerCase();
}
