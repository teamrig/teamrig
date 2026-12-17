import { errorMessage } from "../../core/guards.js";
import { ENV, KIT_NAME } from "../../core/home.js";
import { sessionTitleOf } from "../../names/title.js";
import { bindByEnv, bindByProcess, bindByTitle, bindHint, boundElsewhereNote, hintReason, processBoundNote, refreshedIn } from "../../hooks/bind.js";
import { firstHint, JsonlHintLog } from "../../hooks/hint-log.js";
import { isHostTitle, recordHostTitle } from "../../hooks/host-title.js";
import { injectFor } from "../../inbox/inject.js";
import { RefreshStore } from "../../refresh/store.js";
import { agedLogOf } from "../aged-logs.js";
import { hostNameOf, transcriptsIfKept } from "../host.js";
import { hostSessionAbove } from "../session-process.js";
import { loadTree } from "../tree.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { tabBoundInAnotherTeam } from "./tab-session.js";
/**
 * Reads the title once for everything a hook does with it; it never throws. On a host that keeps no transcript
 * teamrig can read, only the event's own title counts.
 */
export async function readTitle(runtime, source) {
    try {
        return { kind: 'read', title: await sessionTitleOf(transcriptsIfKept(runtime), source, runtime.files) };
    }
    catch (error) {
        return { kind: 'failed', error: errorMessage(error) };
    }
}
const NO_TITLE = { kind: 'read', title: undefined };
/**
 * The title read at a session's start, with one the host gave a fork read as none (hooks/host-title.ts): recorded,
 * so the prompts after read it as none too, and the tab gets its session's name back instead of a rename. A log that
 * cannot be written leaves the title as read.
 */
export async function titleAtStart(runtime, kit, start, hostSession, read) {
    if (start !== 'forked' || hostSession === undefined || read.kind === 'failed' || read.title === undefined) {
        return read;
    }
    try {
        await recordHostTitle(new JsonlHintLog(agedLogOf(runtime, kit.paths, 'bind-hints')), hostSession, read.title, new Date(runtime.clock.now()));
        return NO_TITLE;
    }
    catch {
        return read;
    }
}
/** The title read at a prompt, with the one the host gave the session at its fork (titleAtStart) read as none. */
export async function titleAtPrompt(runtime, kit, hostSession, read) {
    if (read.kind === 'failed' || read.title === undefined) {
        return read;
    }
    try {
        return (await isHostTitle(new JsonlHintLog(agedLogOf(runtime, kit.paths, 'bind-hints')), hostSession, read.title)) ? NO_TITLE : read;
    }
    catch {
        return read;
    }
}
/** The other teams of `team`'s tree, read from every team config of the kit home. */
async function treeTeamsOf(runtime, team) {
    const { tree, teams } = await loadTree(runtime);
    return [...teams].filter(([other]) => other !== team && tree.sameTree(other, team)).map(([other, { roster }]) => ({ team: other, roster }));
}
// Each binder below first looks the tab up in every other team of the kit home (T3127): the hook's team can follow
// the event's folder, which a tool call moves, so a tab bound in one team bound in another by its title, its process
// or `$TEAMRIG_SESSION`, and wrote there. A failed lookup throws into the binder's catch, which writes no mark.
/**
 * Binds the tab to the session its title names (hooks/bind.ts), unless `$TEAMRIG_SESSION` or a mark
 * already names it, or it is bound in another team. It never throws, so the hook always answers: a failure is an
 * outcome, and the next prompt tries again.
 */
export async function bindTab(runtime, kit, own, hostSession, title) {
    try {
        const envSession = (runtime.env[ENV.session]?.trim() ?? '') !== '';
        // A tab `$TEAMRIG_SESSION` names binds by bindNamedTab, which looks the tab up itself: told once, not twice.
        const elsewhere = envSession ? undefined : await tabBoundInAnotherTeam(runtime, own.team, kit, own.roster, hostSession);
        if (elsewhere !== undefined) {
            return { own, outcome: { kind: 'elsewhere', ...elsewhere } };
        }
        const outcome = await bindByTitle({ marks: inboxDepsOf(runtime, kit.paths).marks, treeTeams: () => treeTeamsOf(runtime, own.team) }, { own, hostSession, envSession, title: title.kind === 'read' ? title.title : undefined, now: new Date(runtime.clock.now()) });
        // A title that could not be read matters only to a tab nothing else binds.
        return { own, outcome: title.kind === 'failed' && outcome.kind === 'untitled' ? { kind: 'failed', error: title.error } : outcome };
    }
    catch (error) {
        return { own, outcome: { kind: 'failed', error: errorMessage(error) } };
    }
}
/**
 * After a /clear its title could not bind: binds the tab to the session that refreshed in this hook's Claude
 * Code process (hooks/bind.ts), and gives the SessionStart note for it. It never throws: a failure is the note.
 */
export async function bindAfterClear(runtime, kit, roster, hostSession) {
    try {
        const elsewhere = await tabBoundInAnotherTeam(runtime, kit.paths.team, kit, roster, hostSession);
        if (elsewhere !== undefined) {
            return `${KIT_NAME}: ${boundElsewhereNote(elsewhere, kit.paths.team)}`;
        }
        const pid = await hostSessionAbove(runtime);
        if (pid === undefined) {
            return undefined;
        }
        const now = new Date(runtime.clock.now());
        const store = new RefreshStore(runtime.files, kit.paths);
        const refreshedHere = async () => {
            const states = new Map();
            for (const id of roster.ids) {
                states.set(id, await store.state(id));
            }
            return refreshedIn(states, pid, now);
        };
        const bound = await bindByProcess({ marks: inboxDepsOf(runtime, kit.paths).marks, refreshedHere }, hostSession, now);
        return bound === undefined ? undefined : processBoundNote(bound.id, hostNameOf(runtime));
    }
    catch (error) {
        return `${KIT_NAME} could not bind this tab by its ${hostNameOf(runtime)} process (${errorMessage(error)}).`;
    }
}
/**
 * Binds the tab `$TEAMRIG_SESSION` names to session `id` (hooks/bind.ts). It never throws, so the start always
 * loads: a failure is the SessionStart note, and the tab's first `inbox read` writes the mark.
 */
export async function bindNamedTab(runtime, kit, roster, id, hostSession) {
    try {
        const elsewhere = await tabBoundInAnotherTeam(runtime, kit.paths.team, kit, roster, hostSession);
        if (elsewhere !== undefined) {
            return `${KIT_NAME}: ${boundElsewhereNote(elsewhere, kit.paths.team)}`;
        }
        await bindByEnv(inboxDepsOf(runtime, kit.paths).marks, id, hostSession, new Date(runtime.clock.now()));
        return undefined;
    }
    catch (error) {
        return `${KIT_NAME} could not bind this tab to the \`${id}\` session (${errorMessage(error)}); its first \`inbox read\` does.`;
    }
}
/** The prompt hook's line for a tab it could not bind, once per Claude Code session and reason; undefined otherwise. */
export async function bindHintOnce(runtime, kit, binding, hostSession) {
    const hint = bindHint(binding.outcome, binding.own, KIT_NAME);
    const reason = hintReason(binding.outcome);
    if (hint === undefined || reason === undefined) {
        return undefined;
    }
    const log = new JsonlHintLog(agedLogOf(runtime, kit.paths, 'bind-hints'));
    return (await firstHint(log, hostSession, reason, new Date(runtime.clock.now()))) ? hint : undefined;
}
/**
 * The session's new inbox lines for this prompt (inbox/inject.ts) on the team's clock, recorded as shown; undefined
 * when none wait. It never throws: injectFor shows nothing it cannot record, and a write an AI CLI's sandbox refuses
 * would otherwise lose the prompt's whole reply (T6110), so a failure becomes a line naming it and the read that
 * prints the lines.
 */
export async function inboxLinesFor(runtime, kit, session, hostSession, zone) {
    try {
        return await injectFor(inboxDepsOf(runtime, kit.paths), { area: session, hostSession, now: new Date(runtime.clock.now()), zone, command: KIT_NAME });
    }
    catch (error) {
        return `${KIT_NAME} could not show your new inbox lines (${errorMessage(error)}); \`${KIT_NAME} inbox read --session ${session}\` prints them.`;
    }
}
