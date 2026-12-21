import { ADVISORY_COLLABORATORS_COMMAND } from "../../composition/advisory-command.js";
import { advisoriesOf } from "../../composition/advisories.js";
import { planCollaborators } from "../../issues/advisory-plan.js";
import { KIT_NAME } from "../../core/home.js";
import { printable } from "../../core/printable.js";
import { SecretScanner } from "../../core/secrets.js";
import { isLogin } from "../../issues/login.js";
import { answerNamesLogin, approvedTaskOf } from "../../register/approval.js";
import { noPositionals, requiredFlag } from "../args.js";
import { openTeamKit, requireConfig } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
import { approversIn } from "../ship-approval.js";
import { listedTracker } from "./listed-tracker.js";
import { checkedRepo } from "./team-repo.js";
/**
 * {@link ADVISORY_COLLABORATORS_COMMAND} `--add <login> | --remove <login> [--advisory <id>] [--repo <owner/name>]
 * [--task <T id>] [--yes]` (T7373): gives one person a seat on the private security advisories of the team's listed repositories that are
 * still open (in triage or a draft), or takes it away, so a team never hand-edits who may read a report. Without
 * `--yes` it reads the open advisories and prints what it would change, writing nothing; with it, it sets each
 * advisory's lists, every other user and team kept. Adding someone reaches unpublished vulnerability reports, so `--add
 * --yes` needs `--task`: a task of the caller's that the caller's leader approved with a note naming the login (a root
 * team's lead acts alone); a removal and any preview need none. Exit 1 when a repository could not be read or an
 * advisory not changed, 2 when refused.
 */
export async function advisoryCollaborators(args, runtime) {
    noPositionals(args);
    const change = changeOf(args);
    const only = args.flags.get('advisory')?.trim();
    const write = args.switches.has('yes');
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const say = (line) => runtime.out.stdout(line);
    const listed = await listedTracker(runtime, config, 'read', args.flags.get('repo'));
    if (listed.kind === 'off') {
        say(listed.line);
        return EXIT.ok;
    }
    const { tracker, repos } = listed;
    if (write && change.kind === 'add') {
        await clearAdd(args, runtime, repos[0] ?? '', change.login);
    }
    const advisories = advisoriesOf(runtime.run, runtime.credentials, runtime.env, new SecretScanner(config.register.secretPatterns));
    const told = new Set();
    let failed = false;
    let changed = 0;
    for (const repo of repos) {
        const reach = await tracker.reach(repo, write ? 'write' : 'read');
        if (reach.kind === 'unreachable') {
            say(`FAILED ${repo}: ${reach.reason}`);
            failed = true;
            continue;
        }
        if (!told.has(reach.scope)) {
            told.add(reach.scope);
            say(`ACCESS ${reach.access}`);
        }
        const end = await collaboratorsOn({ advisories, repo, change, only, write, say });
        changed += end.changed;
        failed ||= end.failed;
    }
    const flag = `--${change.kind} ${change.login}`;
    say(write ? `WROTE ${String(changed)} advisory change(s)` : `PREVIEW nothing was written; ${KIT_NAME} ${ADVISORY_COLLABORATORS_COMMAND} ${flag} --yes makes the changes above`);
    return failed ? EXIT.failed : EXIT.ok;
}
/** The one change `--add` or `--remove` asks, its login of a login's shape; refused for neither, both or a bad login. */
function changeOf(args) {
    const add = args.flags.get('add');
    const remove = args.flags.get('remove');
    if ((add === undefined) === (remove === undefined)) {
        throw new RefusedError('give exactly one of --add <login> or --remove <login>');
    }
    const kind = add === undefined ? 'remove' : 'add';
    const login = (add ?? remove ?? '').trim();
    if (!isLogin(login)) {
        throw new RefusedError(`--${kind} ${JSON.stringify(login)} is no login: letters, digits and single inner hyphens, at most 39`);
    }
    return { kind, login };
}
/**
 * Refuses an `--add --yes` the caller's leader did not approve for this login (addRefusal); returns when it may go.
 * The caller must be on the team and the repository the team's, as for every write of `issue` and `pr`.
 */
async function clearAdd(args, runtime, repo, login) {
    const checked = await checkedRepo(args, runtime, repo);
    const approvers = approversIn(checked.team.paths.team, checked.config, checked.caller, checked.team.above);
    if (approvers.length === 0) {
        return;
    }
    const id = requiredFlag(args.flags, 'task').trim().toUpperCase();
    const task = (await checked.team.register.snapshot()).state.tasks.get(id);
    const refused = addRefusal({ id, task, caller: checked.caller, approvers, login });
    if (refused !== undefined) {
        throw new RefusedError(`${refused}; nothing was read or written`);
    }
}
/**
 * Why `--add` may not go, else undefined: the task must exist, be the caller's own (only its owner acts on it), wait
 * on the approval of one of the caller's leaders and have it, and that answer must name the login as a word, so an
 * approval to add one person lets in no other. A caller with no leader (a root team's lead) needs none.
 */
export function addRefusal(check) {
    const { id, task, caller, approvers, login } = check;
    if (approvers.length === 0) {
        return undefined;
    }
    if (task === undefined) {
        return `${id} is no task in the register: give --task a task of yours approved to add ${login}`;
    }
    if (task.owner !== caller) {
        return `${id} is ${task.owner}'s task, not ${caller}'s: give --task one of your own`;
    }
    if (approvedTaskOf([task], caller, approvers) === undefined) {
        return `${id} has no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0] ?? ''} with a note naming ${login}`;
    }
    if (!answerNamesLogin(task, login)) {
        return `the approval of ${id} does not name ${login}: ask for an approval naming that login`;
    }
    return undefined;
}
/**
 * Reads `repo`'s open advisories, prints the plan (one line per advisory to change, its summary escaped: it is a
 * reporter's text) and, writing, sets each in turn. The first failed write stops the repository, since a refused token
 * or a rate limit would refuse the rest too; a rerun reads again and changes only what is left.
 */
export async function collaboratorsOn(run) {
    const { advisories, repo, change, only, write, say } = run;
    const read = await advisories.openAdvisories(repo);
    if (read.kind === 'failed') {
        say(`FAILED ${repo}: ${read.reason}`);
        return { changed: 0, failed: true };
    }
    const picked = only === undefined ? read.advisories : read.advisories.filter((advisory) => advisory.id.toLowerCase() === only.toLowerCase());
    if (only !== undefined && picked.length === 0) {
        say(`FAILED ${repo}: no open advisory ${printable(only)} (in triage or a draft) that this access can see`);
        return { changed: 0, failed: true };
    }
    const plan = planCollaborators(picked, change);
    const verb = change.kind === 'add' ? 'ADD' : 'REMOVE';
    say(`REPO ${repo}: ${String(plan.writes.length)} open advisory(ies) to change, ${String(plan.unchanged.length)} already as asked`);
    plan.writes.forEach(({ advisory }) => say(`${verb} ${change.login} ${advisory.id} (${advisory.state}): ${printable(advisory.summary)}`));
    if (!write) {
        return { changed: 0, failed: false };
    }
    let changed = 0;
    for (const step of plan.writes) {
        const end = await advisories.setCollaborators(repo, step.advisory.id, step.collaborators);
        if (end.kind === 'failed') {
            say(`FAILED ${repo}: ${String(changed)} of ${String(plan.writes.length)} advisory(ies) changed, then: ${end.reason}; a rerun changes the rest`);
            return { changed, failed: true };
        }
        changed += 1;
    }
    return { changed, failed: false };
}
