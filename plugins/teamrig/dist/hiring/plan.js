import { isDefaultModel, isModel, launchModelProblem, launchOf, teamLaunchOf } from "../config/launch.js";
import { LeadTree } from "../config/lead-tree.js";
import { ownerAsk } from "../config/tree.js";
import { isRecord } from "../core/guards.js";
import { ID_PATTERN } from "../core/ids.js";
import { formatUtcDay, parseUtcDay } from "../core/time.js";
/**
 * The plan behind `hire`: a new session written into the team config within `hiring`'s policy. No count of hires
 * bounds it: the host's room bounds who is at the office (`hire --yes` checks it), the leader decides who is hired.
 * Pure: it takes the file's JSON and the config read from it, and returns the next JSON and the record to log, so
 * the command can preview before it writes. The new file is checked afterwards by the config parser every command
 * reads with (the id's and name's rules live there).
 */
const DAY_MS = 86_400_000;
function recordAt(record, key) {
    const value = record[key];
    return isRecord(value) ? value : {};
}
/** A review day given on the command line, `YYYY-MM-DD` (UTC), as written back; refused when it has passed. */
export function checkedReviewDay(text, now) {
    const day = parseUtcDay(text);
    if (day === undefined) {
        return { ok: false, problem: `the review day "${text}" is not a YYYY-MM-DD date` };
    }
    if (formatUtcDay(day) < formatUtcDay(new Date(now))) {
        return { ok: false, problem: `the review day ${text} has passed` };
    }
    return { ok: true, value: formatUtcDay(day) };
}
function reviewDayOf(request, config) {
    if (request.reviewBy === undefined) {
        return { ok: true, value: formatUtcDay(new Date(request.now + config.hiring.reviewDays * DAY_MS)) };
    }
    return checkedReviewDay(request.reviewBy, request.now);
}
/**
 * Why `by` may not hire, or undefined when it may: a lead hires, the team's lead or a sub-lead (T781), and a
 * sub-lead's hire joins its own group, so work it hires for never leaves the group (T509).
 */
export function hirerProblem(config, by) {
    return new LeadTree(config).isLeader(by) ? undefined : `only a lead hires sessions: the lead (${config.roles.lead}), or a sub-lead into its own group`;
}
/** Whom the hirer asks for the owner's approval: a sub-lead its own leader, who takes it up; the lead {@link ownerAsk}. */
function approvalAsk(config, by) {
    const leader = new LeadTree(config).leaderOf(by);
    return by === config.roles.lead || leader === undefined ? ownerAsk(config) : `${leader}, your leader, who takes it to the owner`;
}
/** The refusal under `hiring.policy`, or undefined when it allows this hire. */
function policyProblem(config, request) {
    switch (config.hiring.policy) {
        case 'off':
            return 'hiring.policy is off: the team takes no hires by command';
        case 'owner':
            return request.approvedBy === undefined || request.approvedBy.trim() === ''
                ? `hiring.policy is owner: the owner approves each hire; ask ${approvalAsk(config, request.by)}, then pass --approved-by "<who>"`
                : undefined;
        case 'lead':
        case 'automatic':
            return undefined;
    }
}
/**
 * What a hire told neither way writes for one launch key: nothing where the team has a default, so a later change of
 * it reaches the session, else the lead's own value. A burst hire is held to the lead's (src/hiring/burst-hire.ts), so
 * it writes that where the team's differs.
 */
function unaskedValue(team, leads, burst) {
    return team === undefined || (burst && team !== leads) ? leads : undefined;
}
/** The new session's `launch` entry: each flag as given, a key left out as `unaskedValue` has it. */
function hiredLaunch(config, request, leadDefault) {
    const { lead } = config.roles;
    const leads = lead === undefined ? {} : launchOf(config, lead, leadDefault);
    const team = teamLaunchOf(config);
    const burst = request.burst !== undefined;
    const model = request.model ?? unaskedValue(team.model, leads.model, burst);
    const effort = request.effort ?? unaskedValue(team.effort, leads.effort, burst);
    // `default` says nothing the unset key does not, unless the team's model would fill that key.
    const unsaid = model === undefined || (isDefaultModel(model) && team.model === undefined);
    return { ...(unsaid ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
}
/**
 * The new session written into `sessions`, `names` and `launch`, and its hire record; or why not. A sub-lead's hire is
 * also listed under it in `leads`, and a hire for an unheld oversight role (`role`) is written as its holder. Unless
 * told otherwise it launches on the team's default model and effort, or on the lead's own where the team sets none,
 * whoever hires it; a burst hire stays on the lead's. It gets no fixed daily budget: like any session,
 * its part of the team's daily budget follows its share and its queued work (src/budget/parts.ts).
 */
export function planHire(file, config, request, host) {
    const refusal = hirerProblem(config, request.by) ?? policyProblem(config, request);
    if (refusal !== undefined) {
        return { ok: false, problem: refusal };
    }
    if (request.scope.trim() === '' || request.reason.trim() === '') {
        return { ok: false, problem: 'a hire needs its job (--scope) and why it is needed (--reason)' };
    }
    if (!ID_PATTERN.test(request.id)) {
        return { ok: false, problem: `"${request.id}" is not a session id: a lowercase letter, then up to 31 lowercase letters, digits or -` };
    }
    if (config.sessions.includes(request.id)) {
        return { ok: false, problem: `${request.id} is already on the team` };
    }
    const holder = request.role === undefined ? undefined : config.roles[request.role];
    if (request.role !== undefined && holder !== undefined) {
        return { ok: false, problem: `roles.${request.role} is held by ${holder} already: hire without --role (no command frees or moves a role yet)` };
    }
    const sessions = file['sessions'];
    if (!Array.isArray(sessions)) {
        return { ok: false, problem: 'the config has no sessions list to add to' };
    }
    // The name's shape first, then whether this host runs it: a name of another provider's would not start.
    const modelProblem = request.model === undefined ? undefined : (isModel(request.model) ?? launchModelProblem({ model: request.model }, host));
    if (modelProblem !== undefined) {
        return { ok: false, problem: `--model ${request.model}: ${modelProblem}` };
    }
    const reviewBy = reviewDayOf(request, config);
    if (!reviewBy.ok) {
        return reviewBy;
    }
    const launch = hiredLaunch(config, request, host.leadDefault);
    const subLead = request.by === config.roles.lead ? undefined : request.by;
    const next = {
        ...file,
        sessions: [...sessions, request.id],
        ...(request.name === undefined ? {} : { names: { ...recordAt(file, 'names'), [request.id]: request.name } }),
        launch: { ...recordAt(file, 'launch'), [request.id]: launch },
        ...(subLead === undefined ? {} : { leads: { ...recordAt(file, 'leads'), [subLead]: [...(config.leads[subLead] ?? []), request.id] } }),
        ...(request.role === undefined ? {} : { roles: { ...recordAt(file, 'roles'), [request.role]: request.id } }),
    };
    const hire = {
        kind: 'hire',
        session: request.id,
        scope: request.scope.trim(),
        reason: request.reason.trim(),
        ...(request.approvedBy === undefined ? {} : { approvedBy: request.approvedBy.trim() }),
        ...launch,
        reviewBy: reviewBy.value,
        ...(request.burst === undefined ? {} : { burst: request.burst }),
        by: request.by,
        at: request.now,
    };
    return { ok: true, value: { config: next, hire, leader: request.by } };
}
