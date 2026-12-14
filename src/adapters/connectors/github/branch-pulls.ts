import { isRecord, recordField, type HostBranchPulls, type PullState } from '../../../plugin-api/index.ts';
import type { GhRunner } from './gh.ts';
import { repoPage, runRead, type ReadKind } from './issues.ts';
import { PULL_READ } from './pulls.ts';
import { BRANCH_PULLS_BATCH, branchPullsArgs, HEAD_VARIABLES } from './queries.ts';
import type { RepoAccess } from './tokens.ts';

/**
 * The pull requests a repository's branches head (codehost.branch-pulls, T6932), read for `branch prune` before it
 * deletes a branch on the remote: BRANCH_PULLS_BATCH branches a read, each read one `gh api graphql` of queries.ts
 * BRANCH_PULLS_QUERY. A pull request from a fork is left out, as its head is a branch of the fork. A branch heading
 * more pull requests than one read lists reads as heading an open one too, so a pull request the read could not see
 * still keeps the branch.
 */

/** How a failed read is worded: it reads pull requests, with the permission they need. */
const BRANCH_PULL_READ: ReadKind = { ...PULL_READ, noun: 'pull requests of its branches' };

/** GraphQL's PullRequestState in teamrig's words. */
const STATE_OF: ReadonlyMap<string, PullState> = new Map<string, PullState>([
  ['OPEN', 'open'],
  ['CLOSED', 'closed'],
  ['MERGED', 'merged'],
]);

/** The states one aliased connection lists, forks left out; undefined when it is no connection of that shape. */
function statesOf(connection: unknown): PullState[] | undefined {
  if (!isRecord(connection)) {
    return undefined;
  }
  const nodes = connection['nodes'];
  const total = connection['totalCount'];
  if (!Array.isArray(nodes) || typeof total !== 'number') {
    return undefined;
  }
  const items: readonly unknown[] = nodes;
  const states: PullState[] = [];
  for (const item of items) {
    const state = isRecord(item) && typeof item['state'] === 'string' ? STATE_OF.get(item['state']) : undefined;
    if (!isRecord(item) || state === undefined) {
      return undefined;
    }
    if (item['isCrossRepository'] !== true) {
      states.push(state);
    }
  }
  return total > items.length ? [...states, 'open'] : states;
}

/** The states each of `heads` maps to in one answer, by the variable its name went in; undefined when the answer is not one. */
export function branchPullsIn(stdout: string, heads: readonly string[]): Map<string, PullState[]> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const data = isRecord(parsed) ? recordField(parsed, 'data') : undefined;
  const repository = data === undefined ? undefined : recordField(data, 'repository');
  if (repository === undefined) {
    return undefined;
  }
  const found = new Map<string, PullState[]>();
  for (const [index, head] of heads.entries()) {
    const states = statesOf(repository[HEAD_VARIABLES[index] ?? '']);
    if (states === undefined) {
      return undefined;
    }
    found.set(head, states);
  }
  return found;
}

/**
 * Reads the pull requests each of `branches` heads in `repo`, as `access` reads it, a batch at a time; a batch short of
 * BRANCH_PULLS_BATCH repeats its last name, as the query takes every variable. Any batch failing fails the read.
 */
export async function readBranchPulls(gh: GhRunner, access: RepoAccess, repo: string, branches: readonly string[]): Promise<HostBranchPulls> {
  const page = repoPage(repo, undefined);
  if (page === null) {
    return { kind: 'failed', reason: `${repo} is not owner/name: check github.repos` };
  }
  const unique = [...new Set(branches)];
  const states = new Map<string, readonly PullState[]>();
  for (let at = 0; at < unique.length; at += BRANCH_PULLS_BATCH) {
    const batch = unique.slice(at, at + BRANCH_PULLS_BATCH);
    const last = batch.at(-1) ?? '';
    const heads = [...batch, ...Array.from({ length: BRANCH_PULLS_BATCH - batch.length }, () => last)];
    const ran = await runRead(gh, access, repo, branchPullsArgs(page.owner, page.name, heads), BRANCH_PULL_READ);
    if (ran.kind === 'failed') {
      return ran;
    }
    const read = branchPullsIn(ran.stdout, batch);
    if (read === undefined) {
      return { kind: 'failed', reason: `gh printed no answer of the pull requests the branches of ${repo} head` };
    }
    for (const [head, found] of read) {
      states.set(head, found);
    }
  }
  return { kind: 'read', states };
}
