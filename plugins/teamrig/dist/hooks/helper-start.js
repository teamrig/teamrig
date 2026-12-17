import { Roster } from "../config/roster.js";
import { ENV } from "../core/home.js";
import { renderCorePack, renderSessionContext } from "../rules/pack.js";
import { unloadedContext } from "./session-start.js";
/** An agent type safe to print in the context: a name such as `general-purpose` or `plugin:reviewer`. */
const AGENT_TYPE = /^[\w.:-]{1,80}$/;
/**
 * The helper a hook event comes from. The host names a helper by its id on the hooks that run inside it (its
 * start, its tool calls, a compaction of its context) and on no hook of the session itself, while the event's
 * session stays the session's. Undefined for a session's own hook: a session started as an agent has a type and
 * no id, and is no helper.
 */
export function helperOf(helper) {
    if (helper?.id === undefined || helper.id === '') {
        return undefined;
    }
    const { id, type } = helper;
    return { agentId: id, agentType: type !== undefined && AGENT_TYPE.test(type) ? type : undefined };
}
/**
 * Whose helper this is and what it leaves to that session. Never "You are the X session": the helper
 * would take the session's identity and set its tasks or message its peers.
 */
function helperLine(roster, input) {
    const { command, agentType } = input;
    const kind = agentType === undefined ? 'a helper' : `a helper (\`${agentType}\`)`;
    const found = input.session === undefined ? undefined : roster.lookup(input.session);
    const known = found !== undefined && found.ok ? found.id : undefined;
    const parent = known === undefined ? 'a session' : `the \`${known}\` session`;
    const name = known === undefined ? '' : ` (name \`${roster.nameOf(known) ?? known}\`)`;
    // T1457 (T348's aim): the full findings land in the task's folder and the reply stays short, so a helper saves
    // its caller's context the tokens it was started to keep out.
    const duty = `The rules above bind you as they bind it, but your brief is your task: leave \`${command} start\`, task statuses, register entries, inbox lines and messages to it unless your brief asks for them.` +
        ` Save your full findings in the folder of the task you work on (\`${command} files T<id>\`; with no task, \`${command} files --notes\`) and return their path and what it needs.`;
    const pass = known === undefined || input.sessionInEnv ? '' : ` $${ENV.session} is not set here, so pass --session ${known} to any \`${command}\` command your brief asks for.`;
    return `You are ${kind} of ${parent} of team \`${input.team}\`${name}. ${duty}${pass}`;
}
/**
 * The context a helper starts with (a SubagentStart, or a compaction inside the helper): the team's core
 * rules and its rules.md, as its session gets them, then whose helper it is. Nothing only a session acts
 * on: no lead lines, live tasks, verify list, refresh, title or model notes. Without a usable config it says
 * why no rules are loaded, in one line.
 */
export function helperStartContext(input) {
    const { load, command } = input;
    if (load.status !== 'loaded') {
        return unloadedContext(input.team, load, command);
    }
    const roster = new Roster(load.config, input.team, input.renames);
    const core = renderCorePack(load.config, command, input.platform, input.clock, input.keptRulesAbove, input.delegated);
    return renderSessionContext(`${core}\n\n${helperLine(roster, input)}`, input.teamRules, command);
}
