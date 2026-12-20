import { isRecord, isStringArray } from "../../../plugin-api/index.js";
const FLAT = {
    SessionStart: 'sessionStart',
    SubagentStart: 'subagentStart',
    UserPromptSubmit: 'prompt',
    Stop: 'stop',
    PermissionRequest: 'permission',
};
const TOOL = {
    PreToolUse: 'preTool',
    PostToolUse: 'postTool',
    PostToolUseFailure: 'postToolFailure',
};
const ROOT = '${CLAUDE_PLUGIN_ROOT}/';
const DEFAULT_TIMEOUT_SECONDS = 15;
function commandOf(handler, root) {
    if (!isRecord(handler) || handler['type'] !== 'command' || handler['command'] !== 'node') {
        return undefined;
    }
    const words = handler['args'];
    if (!isStringArray(words) || words.length === 0) {
        return undefined;
    }
    const first = words[0] ?? '';
    const entry = first.startsWith(ROOT) ? first.slice(ROOT.length) : first.startsWith(`${root}/`) ? first.slice(root.length + 1) : undefined;
    if (entry === undefined || entry === '') {
        return undefined;
    }
    const args = [];
    for (let index = 1; index < words.length; index += 1) {
        const word = (words[index] ?? '').replaceAll(ROOT, `${root}/`);
        if (word === '--host' || word === '--host-event') {
            index += 1;
            continue;
        }
        args.push(word);
    }
    const timeout = handler['timeout'];
    const timeoutMs = (typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_SECONDS) * 1000;
    return { entry, args, timeoutMs };
}
function commandsOf(groups, root) {
    if (!Array.isArray(groups)) {
        return [];
    }
    return groups.flatMap((group) => {
        if (!isRecord(group) || !Array.isArray(group['hooks'])) {
            return [];
        }
        return group['hooks'].flatMap((handler) => {
            const command = commandOf(handler, root);
            return command === undefined ? [] : [command];
        });
    });
}
/** A tool event's matcher groups; a group with no matcher runs for every tool. */
function toolRouteOf(groups, root) {
    if (!Array.isArray(groups)) {
        return { matchers: [], always: [] };
    }
    const matchers = [];
    const always = [];
    for (const group of groups) {
        if (!isRecord(group) || !Array.isArray(group['hooks'])) {
            continue;
        }
        const commands = group['hooks'].flatMap((handler) => {
            const command = commandOf(handler, root);
            return command === undefined ? [] : [command];
        });
        const matcher = group['matcher'];
        if (typeof matcher === 'string' && matcher !== '') {
            matchers.push({ matcher, commands });
        }
        else {
            always.push(...commands);
        }
    }
    return { matchers, always };
}
/**
 * Reads teamrig's shipped hooks file into the bridge's routing table, with `root` (the installed plugin root) in place
 * of `${CLAUDE_PLUGIN_ROOT}`. Undefined for a source that is no hooks file or holds no command the bridge can run.
 */
export function buildRouting(source, root) {
    if (!isRecord(source) || !isRecord(source['hooks'])) {
        return undefined;
    }
    const hooks = source['hooks'];
    const flat = (name) => {
        const groups = hooks[name];
        if (!Array.isArray(groups)) {
            return [];
        }
        // A flat event's group with a matcher is a host-specific filtered line (SessionStart's `clear`), which the
        // bridge cannot tell apart from a new start: only the no-matcher groups run.
        return groups.flatMap((group) => (isRecord(group) && group['matcher'] === undefined ? commandsOf([group], root) : []));
    };
    const routing = {
        sessionStart: flat('SessionStart'),
        subagentStart: flat('SubagentStart'),
        prompt: flat('UserPromptSubmit'),
        stop: flat('Stop'),
        permission: flat('PermissionRequest'),
        preTool: toolRouteOf(isRecord(hooks) ? hooks['PreToolUse'] : undefined, root),
        postTool: toolRouteOf(isRecord(hooks) ? hooks['PostToolUse'] : undefined, root),
        postToolFailure: toolRouteOf(isRecord(hooks) ? hooks['PostToolUseFailure'] : undefined, root),
    };
    const empty = routing.sessionStart.length === 0 &&
        routing.subagentStart.length === 0 &&
        routing.prompt.length === 0 &&
        routing.stop.length === 0 &&
        routing.permission.length === 0 &&
        routing.preTool.matchers.length === 0 &&
        routing.postTool.matchers.length === 0 &&
        routing.postToolFailure.matchers.length === 0;
    return empty ? undefined : routing;
}
/**
 * The Claude tool name an OpenCode tool is matched by, for the hooks file's matchers. Any name it cannot place maps to
 * `mcp__`, so a hooks-file MCP matcher such as `mcp__.*` runs output redaction on it (fail closed); built-ins that must
 * not be redacted get their own names here.
 */
export function claudeToolOf(tool) {
    switch (tool) {
        case 'bash':
        case 'shell':
            return 'Bash';
        case 'read':
            return 'Read';
        case 'grep':
            return 'Grep';
        case 'glob':
            return 'Glob';
        case 'write':
        case 'edit':
        case 'patch':
            return 'Write';
        case 'webfetch':
            return 'WebFetch';
        case 'websearch':
            return 'WebSearch';
        case 'task':
        case 'subagent':
            return 'Task';
        case 'question':
            return 'AskUserQuestion';
        case 'message':
            return 'SendMessage';
        case 'todowrite':
            return 'TodoWrite';
        case 'todoread':
            return 'TodoRead';
        case 'execute':
            return 'Execute';
        case 'skill':
            return 'Skill';
        case 'generate_image':
            return 'GenerateImage';
        case 'generate_video':
            return 'GenerateVideo';
        case 'classify':
            return 'Classify';
        case 'automation_create':
            return 'AutomationCreate';
        case 'search':
            return 'Search';
        case 'opencode_list_mcp_events':
            return 'OpenCode.list_mcp_events';
        case 'opencode_list_mcp_resources':
            return 'OpenCode.list_mcp_resources';
        case 'opencode_models':
            return 'OpenCode.models';
        case 'opencode_read_mcp_resource':
            return 'OpenCode.read_mcp_resource';
        case 'opencode_session_interrupt':
            return 'OpenCode.session_interrupt';
        case 'opencode_session_move':
            return 'OpenCode.session_move';
        case 'opencode_session_rename':
            return 'OpenCode.session_rename';
        case 'opencode_worktree_create':
            return 'OpenCode.worktree_create';
        case 'opencode_worktree_list':
            return 'OpenCode.worktree_list';
        case 'opencode_worktree_remove':
            return 'OpenCode.worktree_remove';
        default:
            return `mcp__${tool}`;
    }
}
/** The commands a tool event runs for `tool`: each matching matcher group in file order, then the no-matcher ones. */
export function commandsFor(route, tool) {
    const name = claudeToolOf(tool);
    const found = [];
    for (const one of route.matchers) {
        try {
            if (new RegExp(`^(?:${one.matcher})$`, 'u').test(name)) {
                found.push(...one.commands);
            }
        }
        catch {
            // A matcher this reader cannot compile matches nothing, never everything.
        }
    }
    found.push(...route.always);
    return found;
}
