import { isRecord, targetText, type HostTransfer, type IssueTarget } from '../../../plugin-api/index.ts';
import { ISSUE_NODE_ID, isRepoName, issueReadArgs, issueTransferArgs, REPO_NODE_ID, repoReadArgs } from './gh.ts';

/** One read as the GitHub host ends it: what gh printed, Not Found, or failed with one plain line. */
export type TransferRead = { readonly kind: 'found'; readonly stdout: string } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** One write as the GitHub host ends it, keeping what gh printed: the move's answer holds the issue's new number. */
export type TransferWrite = { readonly kind: 'done'; readonly stdout: string } | { readonly kind: 'failed'; readonly reason: string };

/** The GitHub host's reads and write the move runs through, each with the access its repository is reached with. */
export interface TransferCalls {
  read(repo: string, args: readonly string[], what: string): Promise<TransferRead>;
  write(target: IssueTarget, args: readonly string[], what: string): Promise<TransferWrite>;
}

/** An issue as the move reads it: its GraphQL node id, and whether it is a pull request (which GitHub never moves). */
export interface IssueNode {
  readonly id: string;
  readonly pull: boolean;
}

/** A repository as the move reads it: its node id, its name as GitHub spells it now, and whether it is private. */
export interface RepoNode {
  readonly id: string;
  readonly name: string;
  readonly private: boolean;
}

/** The JSON gh printed, or undefined when it is not JSON. */
function parsed(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/**
 * The issue a REST issue read names: its `node_id`, and a `pull_request` key for a pull request (the issues path
 * serves both). A pull request's node id starts `PR_`, so its id is kept as it is; an issue's must be an issue id.
 */
export function issueNodeIn(stdout: string): IssueNode | undefined {
  const answer = parsed(stdout);
  if (!isRecord(answer) || typeof answer['node_id'] !== 'string') {
    return undefined;
  }
  const pull = isRecord(answer['pull_request']);
  const id = answer['node_id'];
  return pull || ISSUE_NODE_ID.test(id) ? { id, pull } : undefined;
}

/** The repository a REST repository read names: its `node_id`, `full_name` and `private`, each of its shape. */
export function repoNodeIn(stdout: string): RepoNode | undefined {
  const answer = parsed(stdout);
  if (!isRecord(answer)) {
    return undefined;
  }
  const { node_id: id, full_name: name, private: hidden } = answer;
  return typeof id === 'string' && REPO_NODE_ID.test(id) && typeof name === 'string' && isRepoName(name) && typeof hidden === 'boolean'
    ? { id, name, private: hidden }
    : undefined;
}

/** The issue's number in its new repository, from the answer to gh.ts TRANSFER_MUTATION: a positive safe integer. */
export function movedNumberIn(stdout: string): number | undefined {
  const answer = parsed(stdout);
  const data = isRecord(answer) ? answer['data'] : undefined;
  const transfer = isRecord(data) ? data['transferIssue'] : undefined;
  const issue = isRecord(transfer) ? transfer['issue'] : undefined;
  const number = isRecord(issue) ? issue['number'] : undefined;
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** The owner part of a repository name, lowercased, as GitHub compares owners. */
function ownerOf(repo: string): string {
  return (repo.split('/')[0] ?? '').toLowerCase();
}

/** A read that must find a node of one shape: missing and an answer off the shape are refusals, as nothing is written yet. */
async function nodeRead<T>(calls: TransferCalls, via: string, args: readonly string[], what: string, read: (stdout: string) => T | undefined): Promise<{ readonly kind: 'found'; readonly node: T } | Exclude<HostTransfer, { readonly kind: 'moved' }>> {
  const answer = await calls.read(via, args, what);
  if (answer.kind === 'failed') {
    return answer;
  }
  if (answer.kind === 'missing') {
    return { kind: 'refused', reason: `${what} is not there for the access to ${via}` };
  }
  const node = read(answer.stdout);
  return node === undefined ? { kind: 'refused', reason: `gh printed ${what} in a shape a move cannot take` } : { kind: 'found', node };
}

/**
 * Moves `target` to `toRepo` (T7571): reads the issue, its repository and `toRepo` with the access `target.repo` is
 * reached with, so the token that writes is the one that saw both, then sends the one mutation. GitHub moves an issue
 * only between repositories of one owner, never a pull request and never from a private repository to a public one,
 * so each of those is refused before the write. The issue's place after the move is `toRepo` as GitHub spells it,
 * with the number the answer names.
 */
export async function transferThrough(calls: TransferCalls, target: IssueTarget, toRepo: string): Promise<HostTransfer> {
  const shown = targetText(target);
  const issue = await nodeRead(calls, target.repo, issueReadArgs(target), shown, issueNodeIn);
  if (issue.kind !== 'found') {
    return issue;
  }
  if (issue.node.pull) {
    return { kind: 'refused', reason: `${shown} is a pull request, which GitHub does not move` };
  }
  const from = await nodeRead(calls, target.repo, repoReadArgs(target.repo), `the repository ${target.repo}`, repoNodeIn);
  if (from.kind !== 'found') {
    return from;
  }
  const to = await nodeRead(calls, target.repo, repoReadArgs(toRepo), `the repository ${toRepo}`, repoNodeIn);
  if (to.kind !== 'found') {
    return to;
  }
  if (ownerOf(from.node.name) !== ownerOf(to.node.name)) {
    return { kind: 'refused', reason: `GitHub moves an issue only between repositories of one owner, and ${to.node.name} is not ${ownerOf(from.node.name)}'s` };
  }
  if (from.node.private && !to.node.private) {
    return { kind: 'refused', reason: `GitHub does not move an issue from a private repository to a public one, and ${to.node.name} is public` };
  }
  const moved = await calls.write(target, issueTransferArgs(issue.node.id, to.node.id), 'move');
  if (moved.kind === 'failed') {
    return moved;
  }
  const number = movedNumberIn(moved.stdout);
  return number === undefined
    ? { kind: 'failed', reason: `GitHub took the move of ${shown} to ${to.node.name} but gh printed no new number: look on GitHub before a rerun` }
    : { kind: 'moved', target: { repo: to.node.name, number } };
}
