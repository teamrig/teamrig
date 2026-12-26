import { hostname } from 'node:os';
import { join } from 'node:path';
import { ALERTS_SENDER, NOTICE_KIND_SPECS } from "../chat/kind.js";
import { chatDirOf } from "../chat/places.js";
import { ChatNotices } from "../chat/service.js";
import { startChats } from "../chat/start.js";
import { errorMessage, isRecord } from "../core/guards.js";
import { SecretScanner } from "../core/secrets.js";
import { postLine } from "../inbox/inbox.js";
import { markedSessionOf } from "./commands/hook-input.js";
import { inboxDepsOf } from "./inbox-deps.js";
import { fileLockOf } from "./file-locks.js";
import { identityOf } from "./host.js";
import { openKit, rosterOf, teamZone } from "./kit.js";
/**
 * Who raises a notice of `kind`. An alert kind is raised by teamrig's own jobs alone. A lead kind is the lead's only
 * when the host's session this run works for is bound to it; `--session` and `$TEAMRIG_SESSION` are the caller's own
 * words, so they never count, and a run with no bound session is a worker's.
 */
async function callerOf(runtime, team, kind) {
    if (NOTICE_KIND_SPECS[kind].sender === 'alerts') {
        return 'alerts';
    }
    const bound = await markedSessionOf(runtime, team, team.roster, identityOf(runtime).sessionId ?? null);
    return bound === team.config.roles.lead ? 'lead' : 'worker';
}
/**
 * A page notice (#2806) beside the owner's webhook page, from the host's alert job, on `team`'s own chat config: a
 * page raised where no kit opens has nothing to read its connectors from, and goes by webhook alone.
 */
export async function raiseChatPage(runtime, team, fields) {
    try {
        const kit = await openKit(runtime, team);
        if (kit.load.status !== 'loaded') {
            return { kind: 'off' };
        }
        const { config } = kit.load;
        return await raiseChatNotice(runtime, { paths: kit.paths, config, roster: await rosterOf(runtime, kit, config) }, { kind: 'page', fields: { ...fields } });
    }
    catch (error) {
        return { kind: 'error', reason: errorMessage(error) };
    }
}
/** The machine's names a notice must never carry: its full host name and its first label. */
function machineNames() {
    const full = hostname().trim();
    const short = full.split('.')[0] ?? full;
    return [...new Set([full, short].filter((name) => name.length >= 3))];
}
/** The lead's line from the chat path, posted to its inbox without a wake: the chat is beside the inbox, never above it. */
async function tellLeadOf(runtime, { paths, config }, scanner, line) {
    await postLine(inboxDepsOf(runtime, paths).inboxes, scanner, { to: config.roles.lead, from: ALERTS_SENDER, text: line, now: new Date(runtime.clock.now()) });
}
/** The team's chat connectors built and started, and the service over them. */
async function openChats(runtime, team, scanner) {
    const { paths, config, roster } = team;
    const { lead } = config.roles;
    const built = await runtime.chats.ports(config, { run: runtime.run, http: runtime.http, credentials: runtime.credentials, env: runtime.env, scanner, stamp: false });
    const started = await startChats(built.ports);
    const dir = chatDirOf(paths);
    const notices = new ChatNotices({
        scanner,
        hostNames: machineNames(),
        zone: teamZone(config, runtime),
        aliases: config.chat.aliases,
        files: runtime.files,
        lock: fileLockOf(runtime, join(dir, 'outbox.lock'), config.lock),
        clock: runtime.clock,
        dir,
        team: paths.team,
        leadId: lead,
        leadName: roster.nameOf(lead) ?? lead,
        caps: config.chat.caps,
        notices: config.chat.notices,
        connectors: started.ready,
        tellLead: (line) => tellLeadOf(runtime, team, scanner, line),
    });
    return { notices, faults: [...built.problems, ...started.lines], ready: Object.keys(started.ready).length };
}
/** Raises `event` for `team`; see the module comment. */
export async function raiseChatNotice(runtime, team, event) {
    const { paths, config } = team;
    if (Object.keys(config.connectors).length === 0) {
        return { kind: 'off' };
    }
    const scanner = new SecretScanner(config.register.secretPatterns);
    try {
        const opened = await openChats(runtime, team, scanner);
        const by = await callerOf(runtime, team, event.kind);
        const result = await opened.notices.raise(by, { kind: event.kind, team: paths.team, ...(event.task === undefined ? {} : { task: event.task }), fields: event.fields });
        // A connector that did not start is told only when the notice could not go: a steady fault is not a line per event.
        if (result.kind === 'unrouted') {
            for (const line of opened.faults) {
                await tellLeadOf(runtime, team, scanner, line);
            }
        }
        return result;
    }
    catch (error) {
        const reason = errorMessage(error);
        await tellLeadOf(runtime, team, scanner, `chat notice not sent: ${reason}`).catch(() => undefined);
        return { kind: 'error', reason };
    }
}
/**
 * Sends what the outbox holds once its digest window or the hour's cap has room: a digest held after the first goes
 * only on a later flush. Run from a hook that ticks in every tab; it reads one file and returns while nothing waits,
 * so a team with no chat connector, or an empty outbox, loads no adapter. Never throws.
 */
export async function flushChatOutbox(runtime, team) {
    if (Object.keys(team.config.connectors).length === 0 || !(await outboxWaits(runtime, team.paths))) {
        return 0;
    }
    try {
        const opened = await openChats(runtime, team, new SecretScanner(team.config.register.secretPatterns));
        return opened.ready === 0 ? 0 : (await opened.notices.flush()).sent;
    }
    catch {
        // The next tick tries again; a raise tells the lead what is wrong.
        return 0;
    }
}
/** Whether the outbox file holds a pending notice or a delivery, read without the lock: a hint, the flush rereads it. */
async function outboxWaits(runtime, paths) {
    try {
        const text = await runtime.files.read(join(chatDirOf(paths), 'outbox.json'));
        if (text === undefined) {
            return false;
        }
        const parsed = JSON.parse(text);
        return isRecord(parsed) && ((Array.isArray(parsed['pending']) && parsed['pending'].length > 0) || (Array.isArray(parsed['deliveries']) && parsed['deliveries'].length > 0));
    }
    catch {
        return false;
    }
}
