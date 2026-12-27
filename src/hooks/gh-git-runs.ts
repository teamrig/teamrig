import type { ShellWord } from '../push-guard/tokenizer.ts';
import { ghCommandSlotOf } from './gh-writes.ts';

/**
 * The gh commands that start git to change a checkout, make a clone or push (T7103). `teamrig gh` hands a key to API
 * calls alone, so it leaves these to git itself, which gets its key from `teamrig git-credential`, or to the `gh api`
 * call that does the remote half. The exec guard's check on raw reads names the same route, so its refusal never
 * points at a line `teamrig gh` refuses.
 */

/** A gh call that starts git: the command, and what to run in its place. */
export interface GhGitRun {
  readonly what: string;
  readonly instead: string;
}

/** The host the clone lines name: the saved keys are for it alone. */
const WEB_HOST = 'github.com';

const CHECKOUT = '`git fetch origin pull/<number>/head`, then `git switch --detach FETCH_HEAD`';
const CREATE_PR = 'push the branch with `git push`, then open it with `teamrig gh -- api repos/<owner>/<name>/pulls -f title=<title> -f head=<branch> -f base=<branch> -f body=<text>`';
const CREATE_REPO = '`teamrig gh -- api orgs/<owner>/repos -f name=<name>` (`api user/repos` for your own account), then `git clone` or `git push`';

/** The commands that start git, `gh <group> <command>` with gh's own aliases, to what runs in their place. */
const GIT_RUNS: ReadonlyMap<string, string> = new Map([
  ['pr checkout', CHECKOUT],
  ['pr co', CHECKOUT],
  ['pr create', CREATE_PR],
  ['pr new', CREATE_PR],
  ['issue develop', '`git switch -c <branch>`, then `git push -u origin <branch>`'],
  ['repo clone', `\`git clone https://${WEB_HOST}/<owner>/<name>.git\``],
  ['repo create', CREATE_REPO],
  ['repo new', CREATE_REPO],
  ['repo fork', '`teamrig gh -- api -X POST repos/<owner>/<name>/forks`, then `git clone` the fork'],
  ['repo sync', '`git pull --ff-only` in the folder, or `teamrig gh -- api repos/<owner>/<name>/merge-upstream -f branch=<branch>` for a fork on its host'],
  ['gist clone', `\`git clone https://gist.${WEB_HOST}/<id>.git\``],
]);

/** The commands that start git only to delete the branch once they are done. */
const BRANCH_DELETERS: ReadonlySet<string> = new Set(['pr merge', 'pr close']);

/** `--delete-branch`, or a word of short flags holding its `d`, a value written against its flag too: gh's switches differ per command. */
const DELETES_BRANCH = /^(?:--delete-branch(?:=.*)?|-[A-Za-z]*d.*)$/su;

/** The git run a gh call's words (after `gh`) start, or undefined for a call that only talks to the API. */
export function ghGitRunOf(words: readonly ShellWord[]): GhGitRun | undefined {
  const [group] = words;
  if (group === undefined) {
    return undefined;
  }
  if (group.text === 'co') {
    return { what: 'gh co', instead: CHECKOUT };
  }
  const slot = ghCommandSlotOf(words.slice(1));
  if (slot.kind !== 'command' || slot.command === undefined) {
    return undefined;
  }
  const command = `${group.text} ${slot.command.text}`;
  const instead = GIT_RUNS.get(command);
  if (instead !== undefined) {
    return { what: `gh ${command}`, instead };
  }
  return BRANCH_DELETERS.has(command) && slot.rest.some((word) => DELETES_BRANCH.test(word.text))
    ? { what: `gh ${command} --delete-branch`, instead: 'the same line without `-d`/`--delete-branch` (and each short flag and its value in a word of its own), then delete the branch with git' }
    : undefined;
}
