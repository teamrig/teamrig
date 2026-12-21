import type { ShellWord } from '../push-guard/tokenizer.ts';
import { apiEndpointOf, endpointPath, ghCommandSlotOf } from './gh-writes.ts';

/**
 * The teamrig command that does what a raw `gh` write on one of the team's repositories meant to do (T4819), named
 * in the exec guard's refusal so a session takes it at once instead of retrying gh. teamrig's commands write with the
 * key saved for the team's repositories and check who may; a write no command does yet goes to the session's lead.
 */

const REPLY = '`teamrig issue reply <owner/name#n> --body-file <file>` comments on an issue or pull request';
const CLOSE = '`teamrig issue close <owner/name#n> [--comment <text>]` closes an issue or pull request';
const REOPEN = '`teamrig issue reopen <owner/name#n> [--comment <text>]` reopens a closed issue or pull request';
const TRANSFER = '`teamrig issue transfer <owner/name#n> --to <owner/name> [--yes]` moves an issue to another of the team\'s repositories';
const LABEL = '`teamrig issue label <owner/name#n> --add|--remove <label,...>` sets its labels';
const ASSIGN = '`teamrig issue assign <owner/name#n> --add|--remove <login,...>` sets its assignees';
const EDIT = `\`teamrig issue edit <owner/name#n> --body-file <file>\` replaces its body; ${LABEL}; ${ASSIGN}; ${CLOSE}; ${REOPEN}`;
const OPEN_ISSUE =
  '`teamrig add ... --issue "<title>" --issue-body "<text>"` opens an issue with its task; `teamrig issue open --repo <owner/name> --title <text> --body-file <file>` opens one with no task';
const MERGE = '`teamrig merge`, run in the branch\'s folder, lands a branch (a repository\'s own merge command, such as its pull request flow, runs in its place)';
const PR_HEAD = 'at the head your leader approved, from the session holding its task';
const MERGE_PR = `\`teamrig pr merge <owner/name#n> --head <40-hex sha>\` lands one pull request ${PR_HEAD}; ${MERGE}`;
const REVIEW = `\`teamrig pr approve <owner/name#n> --head <40-hex sha>\` approves one pull request ${PR_HEAD}; for a review comment or a request for changes, ${REPLY}`;
const RERUN = '`teamrig ci rerun <owner/name> --run <id>` starts the failed jobs of one CI run again (T5063)';

/**
 * What a session does when no teamrig command does the write. No session can do it on the team's saved key either,
 * the lead included (T5297): a person does it on GitHub, or the write gets a teamrig command of its own.
 */
export const ASK_LEAD =
  'no teamrig command does this write yet, so no session can do it on the team\'s saved key: ask your lead, who has a person do it on GitHub or adds a teamrig command for it';

/** The teamrig command for each `gh <group> <command>` write; every other write asks the lead. */
export const GH_WRITE_ROUTES: ReadonlyMap<string, string> = new Map([
  ['issue comment', REPLY],
  ['pr comment', REPLY],
  ['issue close', CLOSE],
  ['pr close', CLOSE],
  ['issue reopen', REOPEN],
  ['pr reopen', REOPEN],
  ['issue transfer', TRANSFER],
  ['issue edit', EDIT],
  ['pr edit', EDIT],
  ['issue create', OPEN_ISSUE],
  ['pr create', MERGE],
  ['pr merge', MERGE_PR],
  ['pr review', REVIEW],
  ['run rerun', RERUN],
]);

/** The teamrig command for a `gh api` write, by the `repos/<owner>/<name>/...` path it reaches. */
const API_ROUTES: readonly (readonly [RegExp, string])[] = [
  [/^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/u, REPLY],
  [/^repos\/[^/]+\/[^/]+\/issues\/\d+\/labels(?:\/[^/]+)?$/u, LABEL],
  [/^repos\/[^/]+\/[^/]+\/issues\/\d+\/assignees$/u, ASSIGN],
  [/^repos\/[^/]+\/[^/]+\/(?:issues|pulls)\/\d+$/u, EDIT],
  [/^repos\/[^/]+\/[^/]+\/issues$/u, OPEN_ISSUE],
  [/^repos\/[^/]+\/[^/]+\/pulls$/u, MERGE],
  [/^repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge$/u, MERGE_PR],
  [/^repos\/[^/]+\/[^/]+\/pulls\/\d+\/reviews(?:\/\d+(?:\/events)?)?$/u, REVIEW],
  [/^repos\/[^/]+\/[^/]+\/actions\/(?:runs|jobs)\/\d+\/rerun(?:-failed-jobs)?$/u, RERUN],
];

/** The teamrig command to run in place of a raw gh write, from its words after `gh`; `ASK_LEAD` when none does it. */
export function ghRouteOf(words: readonly ShellWord[]): string {
  const [group] = words;
  if (group === undefined || group.dynamic) {
    return ASK_LEAD;
  }
  if (group.text === 'api') {
    const endpoint = apiEndpointOf(words.slice(1));
    const path = endpoint === undefined || endpoint.dynamic ? undefined : endpointPath(endpoint.text);
    return API_ROUTES.find(([pattern]) => path !== undefined && pattern.test(path))?.[1] ?? ASK_LEAD;
  }
  const slot = ghCommandSlotOf(words.slice(1));
  if (slot.kind !== 'command' || slot.command === undefined || slot.command.dynamic) {
    return ASK_LEAD;
  }
  return GH_WRITE_ROUTES.get(`${group.text} ${slot.command.text}`) ?? ASK_LEAD;
}
