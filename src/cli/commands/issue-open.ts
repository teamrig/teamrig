import { SecretScanner } from '../../core/secrets.ts';
import { isIssueRef, isLocalRef, TASK_ID } from '../../register/model.ts';
import { RegisterPolicy } from '../../register/policy.ts';
import { issueDraftOf } from '../../sync/issue-at-add.ts';
import { issueRef } from '../../sync/map.ts';
import { replacedRefNote } from '../../sync/migrate.ts';
import { onePositional, requiredFlag, type ParsedArgs } from '../args.ts';
import { taskIdOf } from '../inputs.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { openForRef } from './add-issue.ts';
import { bodyFileOf, issueOpen as openPlainIssue } from './issue.ts';
import { reportRotation } from './register.ts';
import { openTeam } from './register-team.ts';
import { checkedRepo, hostsAfter, wordsRefusal } from './team-repo.ts';

/** The switch that says a task's local mark is lifted; `--replace` never covers it, as it is about an issue the task has. */
const LIFT_LOCAL = 'lift-local';

/**
 * `issue open`: with a task id first, that task's issue (openTaskIssue); without one, an issue no task holds
 * (issue.ts). A first word that is no task id goes to the plain form, which takes none and says so.
 */
export async function issueOpen(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (TASK_ID.test(args.positionals[0] ?? '')) {
    return openTaskIssue(args, runtime);
  }
  if (args.switches.has('replace')) {
    throw new RefusedError("--replace gives a task a new issue in place of its own: name the task, such as teamrig issue open T12 --replace");
  }
  if (args.switches.has(LIFT_LOCAL)) {
    throw new RefusedError(`--${LIFT_LOCAL} lifts the local mark of one task: name the task, such as teamrig issue open T12 --${LIFT_LOCAL}`);
  }
  return openPlainIssue(args, runtime);
}

/**
 * `issue open T<n> --title <text> --body-file <path> [--repo <owner/name>] [--replace] [--lift-local]` (T3444): opens
 * one task's issue from public wording and points the task's ref at it, the fix each linked-work refusal names (issues/linked-work.ts).
 * The repository is `--repo`, else the one `teamrig add --issue` opens on; the labels come from the task's type and
 * priority.
 *
 * Everything that can refuse comes before the open: a task already naming an issue (unless `--replace`, so a rerun
 * opens no second one), a task kept off the tracker (unless `--lift-local`: a security hole is
 * kept so), the wording, and whether the caller may change the ref. A ref the register still refuses after the open (a write between the two) closes the new issue as not planned. A design task's issue gets no assignee here:
 * the status push assigns it, as a task holds it. Exit 1 when the tracker failed, 2 when refused, else 0.
 */
async function openTaskIssue(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const id = taskIdOf(onePositional(args, 'task'));
  if (args.flags.has('label')) {
    throw new RefusedError(`--label is for an issue no task holds: the labels of ${id}'s issue come from its type and priority`);
  }
  const team = await openTeam(runtime, 'write');
  const { state } = await team.register.snapshot();
  const task = state.tasks.get(id);
  if (task === undefined) {
    throw new RefusedError(`no task ${id} in this team's register`);
  }
  if (isIssueRef(task.ref) && !args.switches.has('replace')) {
    throw new RefusedError(`${id} already names its issue (${task.ref}): give --replace to open a new one in its place, when that one is a pull request, is gone or sits outside the team's repositories`);
  }
  if (isLocalRef(task.ref) && !args.switches.has(LIFT_LOCAL)) {
    throw new RefusedError(`${id} is kept off the tracker on purpose (${task.ref}), and this opens a public issue: give --${LIFT_LOCAL} only once that reason no longer holds; no issue was opened`);
  }
  const body = await bodyFileOf(requiredFlag(args.flags, 'body-file'), runtime, team.config);
  const wording = { title: requiredFlag(args.flags, 'title'), body, repo: args.flags.get('repo'), repoFlag: '--repo', type: task.type ?? undefined, priority: task.priority };
  const draft = issueDraftOf(id, wording, team.config.github, new SecretScanner(team.config.register.secretPatterns));
  if (!draft.ok) {
    throw new RefusedError(draft.error);
  }
  const checked = await checkedRepo(args, runtime, draft.value.repo);
  const titleRefused = wordsRefusal(checked, '--title', draft.value.title);
  if (titleRefused !== undefined) {
    throw new RefusedError(titleRefused);
  }
  // The issue has no number before it opens; who may set the ref is judged the same for any number.
  const judged = new RegisterPolicy(team.config, team.above).update(task, checked.caller, { ref: issueRef(draft.value.repo, 1) }, undefined, state);
  if (!judged.ok) {
    throw new RefusedError(`${judged.error}; no issue was opened`);
  }
  const hosts = await hostsAfter(checked, runtime, { flag: '--body-file', text: body });
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const say = (line: string): void => runtime.out.stdout(line);
  const note = task.ref === null ? undefined : replacedRefNote(task.ref);
  const words = { issue: `${id}'s issue`, unchanged: `${id} is unchanged`, refused: `${id} refused its ref` };
  const end = await openForRef(say, hosts.tracker, draft.value, (ref) => team.register.update(checked.caller, id, { ref }, note), words);
  if (end.kind === 'failed') {
    return EXIT.failed;
  }
  if (!end.verdict.ok) {
    throw new RefusedError(end.verdict.error);
  }
  reportRotation(runtime, end.verdict.value.rotation, team.paths);
  say(`OPENED ${id} ${end.ref}${task.ref === null ? '' : ` (its ref was ${task.ref})`}`);
  return EXIT.ok;
}
