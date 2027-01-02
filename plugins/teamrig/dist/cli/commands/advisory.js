import { ADVISORY_ACCEPT_COMMAND, ADVISORY_COLLABORATORS_COMMAND } from "../../composition/connector-commands.js";
import { advisoriesOf } from "../../composition/advisories.js";
import { planCollaborators } from "../../issues/advisory-plan.js";
import { KIT_NAME } from "../../core/home.js";
import { printable } from "../../core/printable.js";
import { SecretScanner } from "../../core/secrets.js";
import { isLogin } from "../../issues/login.js";
import { shownLine } from "../../outside-text/gateway.js";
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
    const listed = await listedTracker(runtime, kit.paths.team, config, 'read', args.flags.get('repo'));
    if (listed.kind === 'off') {
        say(listed.line);
        return EXIT.ok;
    }
    const { tracker, repos } = listed;
    if (write && change.kind === 'add') {
        await clearWrite(args, runtime, repos[0] ?? '', { named: change.login, act: `add ${change.login}` });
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
/**
 * {@link ADVISORY_ACCEPT_COMMAND} `--advisory <id> [--repo <owner/name>] [--task <T id>] [--yes]` (T7616): accepts a
 * private vulnerability report still in triage as a draft advisory, on the team's listed repository that holds it, so a
 * team takes in a report through its CLI rather than the host's page. Without `--yes` it finds the report and prints
 * what it would do, writing nothing; with it, it moves the report to a draft, its text, severity and credits kept.
 * Accepting is the security reviewer's verdict on a report, so `--yes` needs `--task`: a task of the caller's that
 * the caller's leader approved with a note naming the advisory id (a root team's lead acts alone). A report already a
 * draft is left as it is. Exit 1 when no listed repository holds the report open or a read or the accept failed, 2 when
 * refused.
 */
export async function advisoryAccept(args, runtime) {
    noPositionals(args);
    const id = requiredFlag(args.flags, 'advisory').trim();
    const write = args.switches.has('yes');
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const say = (line) => runtime.out.stdout(line);
    const listed = await listedTracker(runtime, kit.paths.team, config, 'read', args.flags.get('repo'));
    if (listed.kind === 'off') {
        say(listed.line);
        return EXIT.ok;
    }
    const { tracker, repos } = listed;
    if (write) {
        await clearWrite(args, runtime, repos[0] ?? '', { named: id, act: `accept ${id}` });
    }
    const advisories = advisoriesOf(runtime.run, runtime.credentials, runtime.env, new SecretScanner(config.register.secretPatterns));
    const told = new Set();
    let failed = false;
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
        const end = await acceptOn({ advisories, repo, id, write, say });
        if (end === 'failed') {
            failed = true;
        }
        else if (end !== 'absent') {
            if (end === 'accepted') {
                say(write ? `WROTE ${printable(id)} accepted as a draft` : `PREVIEW nothing was written; ${KIT_NAME} ${ADVISORY_ACCEPT_COMMAND} --advisory ${printable(id)} --repo ${repo} --yes accepts it`);
            }
            return failed ? EXIT.failed : EXIT.ok;
        }
    }
    if (!failed) {
        say(`FAILED no open advisory ${printable(id)} (in triage or a draft) in ${repos.join(', ')} that this access can see`);
    }
    return EXIT.failed;
}
/**
 * Reads `repo`'s open advisories, finds `id` among them (case aside) and, when it is a report in triage, prints the
 * line (its summary escaped: it is a reporter's text) and, writing, accepts it. A draft is already accepted, so it is
 * left as it is: a rerun after a done accept changes nothing.
 */
export async function acceptOn(run) {
    const { advisories, repo, id, write, say } = run;
    const read = await advisories.openAdvisories(repo);
    if (read.kind === 'failed') {
        say(`FAILED ${repo}: ${read.reason}`);
        return 'failed';
    }
    const advisory = read.advisories.find((open) => open.id.toLowerCase() === id.toLowerCase());
    if (advisory === undefined) {
        return 'absent';
    }
    if (advisory.state === 'draft') {
        say(`UNCHANGED ${repo} ${advisory.id}: already a draft: ${shownLine(advisory.summary)}`);
        return 'draft';
    }
    say(`ACCEPT ${repo} ${advisory.id} (triage to draft): ${shownLine(advisory.summary)}`);
    if (!write) {
        return 'accepted';
    }
    const end = await advisories.acceptReport(repo, advisory.id);
    if (end.kind === 'failed') {
        say(`FAILED ${repo}: ${end.reason}`);
        return 'failed';
    }
    return 'accepted';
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
 * Refuses a gated `--yes` the caller's leader did not approve for what it names (approvalRefusal); returns when it may
 * go. The caller must be on the team and the repository the team's, as for every write of `issue` and `pr`.
 */
async function clearWrite(args, runtime, repo, wanted) {
    const checked = await checkedRepo(args, runtime, repo);
    const approvers = approversIn(checked.team.paths.team, checked.config, checked.caller, checked.team.above);
    if (approvers.length === 0) {
        return;
    }
    const id = requiredFlag(args.flags, 'task').trim().toUpperCase();
    const task = (await checked.team.register.snapshot()).state.tasks.get(id);
    const refused = approvalRefusal({ id, task, caller: checked.caller, approvers, ...wanted });
    if (refused !== undefined) {
        throw new RefusedError(`${refused}; nothing was read or written`);
    }
}
/**
 * Why a gated write (`--add`, an accept) may not go, else undefined: the task must exist, be the caller's own (only its
 * owner acts on it), wait on the approval of one of the caller's leaders and have it, and that answer must name what
 * the write is for (a login, an advisory id) as a word, so an approval to add one person lets in no other and one to
 * accept one report accepts no other. A caller with no leader (a root team's lead) needs none.
 */
export function approvalRefusal(check) {
    const { id, task, caller, approvers, named, act } = check;
    if (approvers.length === 0) {
        return undefined;
    }
    if (task === undefined) {
        return `${id} is no task in the register: give --task a task of yours approved to ${act}`;
    }
    if (task.owner !== caller) {
        return `${id} is ${task.owner}'s task, not ${caller}'s: give --task one of your own`;
    }
    if (approvedTaskOf([task], caller, approvers) === undefined) {
        return `${id} has no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0] ?? ''} with a note naming ${named}`;
    }
    if (!answerNamesLogin(task, named)) {
        return `the approval of ${id} does not name ${named}: ask for an approval naming ${named}`;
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
    plan.writes.forEach(({ advisory }) => say(`${verb} ${change.login} ${advisory.id} (${advisory.state}): ${shownLine(advisory.summary)}`));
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
