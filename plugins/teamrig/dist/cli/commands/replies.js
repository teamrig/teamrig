import { KIT_NAME } from "../../core/home.js";
import { SecretScanner } from "../../core/secrets.js";
import { postLine } from "../../inbox/inbox.js";
import { LeadTree } from "../../config/lead-tree.js";
import { answererOf, formatClocks } from "../../sync/clock.js";
import { assignRefusal, assignReply, owedReplies, replyRowText } from "../../sync/replies.js";
import { noPositionals, onePositional, requiredFlag } from "../args.js";
import { fileLockOf } from "../file-locks.js";
import { githubState } from "../github-state.js";
import { callerOf } from "../inputs.js";
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone } from "../kit.js";
import { readReplies } from "../replies-state.js";
import { EXIT, RefusedError } from "../runtime.js";
import { inboxDepsOf } from "./inbox.js";
/**
 * `replies [--all]`: the replies the caller owes on the team's trackers, apart from its task list, by when each falls
 * due; `--all` every session's (the lead's view). Reads the replies file the sync keeps; writes nothing.
 */
export async function replies(args, runtime) {
    noPositionals(args);
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const all = args.switches.has('all');
    const session = all ? undefined : sessionIdOf(await rosterOf(runtime, kit, config), callerOf(args.flags, runtime.env));
    const now = runtime.clock.now();
    const rows = owedReplies(await readReplies(runtime.files, kit.paths), session, now, config.replies.targetHours);
    if (rows.length === 0) {
        runtime.out.stdout(`NO REPLIES OWED ${session === undefined ? 'by the team' : `by ${session}`}: no thread waits on an answer of ours`);
        return EXIT.ok;
    }
    const zone = teamZone(config, runtime);
    runtime.out.stdout(`REPLIES OWED ${rows.length} ${session === undefined ? 'by the team' : `by ${session}`}, first due first:`);
    for (const row of rows) {
        runtime.out.stdout(`  ${replyRowText(row, now, zone)}`);
    }
    return EXIT.ok;
}
/**
 * `replies assign <ref> --to <session>`: the session that answers this wait in place of its routed owner, until the
 * wait ends (our answer in words); the session given its routed owner back clears it. Written under the sync's lock,
 * so a sync running meanwhile neither loses nor undoes it; the assignee gets one unwoken inbox line. Refuses a ref no
 * clock runs on, a session outside the roster, and a caller who does not lead both the wait's answerer and `to`
 * (assignRefusal): routing replies is a leader's call.
 */
export async function assign(args, runtime) {
    const ref = onePositional(args, 'ref');
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'write');
    const roster = await rosterOf(runtime, kit, config);
    const caller = sessionIdOf(roster, callerOf(args.flags, runtime.env));
    const to = sessionIdOf(roster, requiredFlag(args.flags, 'to'));
    const tree = new LeadTree(config);
    const noClock = `no thread ${ref} waits on an answer of ours; ${KIT_NAME} replies --all lists the refs that do`;
    // The answerer is read under the lock, so the check sees the row the write replaces.
    const outcome = await fileLockOf(runtime, githubState(kit.paths).syncLock, config.lock).run(async () => {
        const clocks = await readReplies(runtime.files, kit.paths);
        const clock = clocks.get(ref);
        if (clock === undefined) {
            return noClock;
        }
        const refusal = assignRefusal(tree, caller, answererOf(clock), to);
        if (refusal !== undefined) {
            return refusal;
        }
        const after = assignReply(clocks, ref, to);
        const assigned = after?.get(ref);
        if (after === undefined || assigned === undefined) {
            return noClock;
        }
        await runtime.files.write(kit.paths.replies, formatClocks(after));
        return assigned;
    });
    if (typeof outcome === 'string') {
        throw new RefusedError(outcome);
    }
    const assigned = outcome;
    const back = assigned.assignedTo === '';
    runtime.out.stdout(back ? `ASSIGNED ${ref} back to ${to}, its routed owner, until this wait ends` : `ASSIGNED ${ref} to ${to} in place of ${assigned.owner}, until this wait ends`);
    if (to !== caller) {
        const text = `${caller} assigned you the answer ${ref} waits on (${assigned.kind}); ${KIT_NAME} replies lists it with its due time`;
        const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to, from: caller, text, now: new Date(runtime.clock.now()) });
        if (problem !== undefined) {
            runtime.out.stdout(`INBOX ${to}: not posted: ${problem}`);
        }
    }
    return EXIT.ok;
}
