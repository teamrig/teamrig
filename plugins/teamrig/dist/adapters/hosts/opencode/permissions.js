import { posix, win32 } from 'node:path';
import { isRecord, } from "../../../plugin-api/index.js";
import { formatJsoncRecord, parseJsoncObject, patchJsoncText } from "./jsonc.js";
/**
 * OpenCode's permission rules. 2.5.1 enforces the legacy `permission` object: each tool key maps to an action string
 * or to a pattern-to-action map, and the last matching rule wins. The v2 `permissions` list loads but 2.5.1 ignores it
 * (docs/proofs/opencode.md), so the writer changes only allow rules in `permission`, keeps the person's other rules
 * and their JSONC comments, and never places a teamrig allow after a person's deny. The doctor reads both forms and
 * counts a deny that exists only in the v2 list as missing. When a later OpenCode drops the legacy object, the writer
 * switches on the host version `steps.version` already reads: `permissionFormatFor` is the seam.
 */
const PERMISSION_KEY = 'permission';
const PERMISSIONS_KEY = 'permissions';
const BACKUP_NAME = 'opencode-settings';
const ALLOW = 'allow';
const DENY = 'deny';
const ASK = 'ask';
const EXECUTE_LINE = 'execute(*)';
/**
 * The writer format for the running host version: 2.5.1 is the floor and enforces the legacy `permission` object.
 * When a later OpenCode drops it, switch on `steps.version` here to the v2 `permissions` list; every reader already
 * reads both forms, and the doctor already says a v2-only deny is missing on 2.5.1.
 */
export function permissionFormatFor(_version) {
    return 'legacy';
}
const RULE_LINE = /^([^()]+)\(([\s\S]*)\)$/u;
/** `shell` and `subagent` are the v2 names for the legacy `bash` and `task` tools. */
function canonicalTool(tool) {
    if (tool === 'shell')
        return 'bash';
    if (tool === 'subagent')
        return 'task';
    return tool;
}
function isEffect(value) {
    return value === ALLOW || value === DENY || value === ASK;
}
function ruleText(rule) {
    return `${rule.tool}(${rule.resource})`;
}
function parseRuleLine(line) {
    const match = RULE_LINE.exec(line);
    const tool = match?.[1]?.trim();
    const resource = match?.[2];
    return tool === undefined || tool === '' || resource === undefined ? undefined : { tool, resource };
}
/** The rules in one legacy permission value, in file order. Invalid entries are ignored on read. */
function legacyRulesIn(permission) {
    if (typeof permission === 'string') {
        return isEffect(permission) ? [{ tool: '*', resource: '*', effect: permission }] : [];
    }
    if (!isRecord(permission)) {
        return [];
    }
    const rules = [];
    for (const [rawTool, value] of Object.entries(permission)) {
        const tool = canonicalTool(rawTool);
        if (typeof value === 'string') {
            if (isEffect(value))
                rules.push({ tool, resource: '*', effect: value });
            continue;
        }
        if (!isRecord(value))
            continue;
        for (const [resource, effect] of Object.entries(value)) {
            if (isEffect(effect))
                rules.push({ tool, resource, effect });
        }
    }
    return rules;
}
/** The v2 `permissions` list as legacy-shaped rules; read so the doctor can see a deny there, never counted as held. */
function v2RulesIn(settings) {
    const list = settings[PERMISSIONS_KEY];
    if (!Array.isArray(list))
        return [];
    const rules = [];
    for (const item of list) {
        if (!isRecord(item))
            continue;
        const action = item['action'];
        const resource = item['resource'];
        const effect = item['effect'];
        if (typeof action !== 'string' || typeof resource !== 'string' || !isEffect(effect))
            continue;
        rules.push({ tool: canonicalTool(action), resource, effect });
    }
    return rules;
}
function uniqueLines(rules) {
    const out = [];
    const seen = new Set();
    for (const rule of rules) {
        const line = ruleText(rule);
        if (!seen.has(line)) {
            seen.add(line);
            out.push(line);
        }
    }
    return out;
}
function readSettings(settings) {
    const permission = settings[PERMISSION_KEY];
    const legacy = legacyRulesIn(permission);
    const allow = permission === undefined || isRecord(permission) || isEffect(permission)
        ? { ok: true, value: uniqueLines(legacy.filter((rule) => rule.effect === ALLOW)) }
        : { ok: false, problem: `${PERMISSION_KEY} is not an object` };
    const deny = uniqueLines([...legacy.filter((rule) => rule.effect === DENY), ...v2RulesIn(settings).filter((rule) => rule.effect === DENY)]);
    return { allow, deny, bypass: permission === ALLOW ? `${PERMISSION_KEY} is ${ALLOW}` : undefined };
}
/** The legacy rules inside agent entries, which load after the top-level rules. */
function agentRulesIn(settings) {
    const agents = settings['agents'];
    if (!isRecord(agents))
        return [];
    const rules = [];
    for (const agent of Object.values(agents)) {
        if (!isRecord(agent))
            continue;
        rules.push(...legacyRulesIn(agent[PERMISSION_KEY]));
    }
    return rules;
}
function actionsOverlap(left, right) {
    return left === right || left === '*' || right === '*';
}
function epsilonClosure(pattern, states) {
    const out = new Set(states);
    let changed = true;
    while (changed) {
        changed = false;
        for (const state of [...out]) {
            if (pattern[state] === '*' && !out.has(state + 1)) {
                out.add(state + 1);
                changed = true;
            }
        }
    }
    return out;
}
function stepGlob(pattern, states, ch) {
    const next = new Set();
    for (const state of states) {
        const token = pattern[state];
        if (token === undefined)
            continue;
        if (token === '*')
            next.add(state);
        else if (token === '?' || token === ch)
            next.add(state + 1);
    }
    return epsilonClosure(pattern, next);
}
function stateKey(left, right) {
    return `${[...left].sort((a, b) => a - b).join(',')}|${[...right].sort((a, b) => a - b).join(',')}`;
}
function patternsOverlapGlob(left, right) {
    const literals = new Set();
    for (const ch of `${left}${right}`) {
        if (ch !== '*' && ch !== '?')
            literals.add(ch);
    }
    let fresh = '\u0001';
    for (let code = 1; code < 0x10000 && literals.has(fresh); code += 1) {
        fresh = String.fromCharCode(code);
    }
    const alphabet = [...literals, fresh];
    const startLeft = epsilonClosure(left, new Set([0]));
    const startRight = epsilonClosure(right, new Set([0]));
    const seen = new Set([stateKey(startLeft, startRight)]);
    const queue = [{ left: startLeft, right: startRight }];
    for (;;) {
        const current = queue.shift();
        if (current === undefined)
            return false;
        if (current.left.has(left.length) && current.right.has(right.length))
            return true;
        for (const ch of alphabet) {
            const nextLeft = stepGlob(left, current.left, ch);
            const nextRight = stepGlob(right, current.right, ch);
            if (nextLeft.size === 0 || nextRight.size === 0)
                continue;
            const key = stateKey(nextLeft, nextRight);
            if (!seen.has(key)) {
                seen.add(key);
                queue.push({ left: nextLeft, right: nextRight });
            }
        }
    }
}
/**
 * Whether some resource matches both whole-value wildcard patterns (`*` and `?`); other characters are literal. A shell
 * pattern ending in ` *` also matches the command without arguments, as OpenCode matches it.
 */
export function patternsOverlap(left, right) {
    const leftVariants = left.endsWith(' *') ? [left, left.slice(0, -2)] : [left];
    const rightVariants = right.endsWith(' *') ? [right, right.slice(0, -2)] : [right];
    return leftVariants.some((one) => rightVariants.some((other) => patternsOverlapGlob(one, other)));
}
function effectiveDenyLines(texts) {
    const top = [];
    const agents = [];
    for (const { text } of texts) {
        const parsed = parseJsoncObject(text);
        if (!parsed.ok)
            return { ok: false, problem: parsed.problem };
        top.push(...legacyRulesIn(parsed.value[PERMISSION_KEY]));
        agents.push(...agentRulesIn(parsed.value));
    }
    // Agent rules load after every top-level rule, so they can override a deny in any file.
    const all = [...top, ...agents];
    const held = [];
    const seen = new Set();
    for (let at = 0; at < top.length; at += 1) {
        const rule = top[at];
        if (rule === undefined || rule.effect !== DENY)
            continue;
        const line = ruleText(rule);
        if (seen.has(line))
            continue;
        let overridden = false;
        for (let laterAt = at + 1; laterAt < all.length; laterAt += 1) {
            const later = all[laterAt];
            if (later === undefined || later.effect === DENY)
                continue;
            if (actionsOverlap(later.tool, rule.tool) && patternsOverlap(later.resource, rule.resource)) {
                overridden = true;
                break;
            }
        }
        if (!overridden) {
            seen.add(line);
            held.push(line);
        }
    }
    return { ok: true, value: held };
}
const SOURCES = new WeakMap();
function parseJsoncSettings(text) {
    const parsed = parseJsoncObject(text);
    if (!parsed.ok)
        return parsed;
    const record = parsed.value;
    SOURCES.set(record, { text, node: parsed.node, original: record });
    return { ok: true, value: record };
}
function formatJsoncSettings(record) {
    const source = SOURCES.get(record);
    if (source !== undefined) {
        const patched = patchJsoncText(source.text, source.node, source.original, record);
        if (patched !== undefined)
            return patched;
    }
    return formatJsoncRecord(record);
}
function carrySource(from, to) {
    const source = SOURCES.get(from);
    if (source !== undefined)
        SOURCES.set(to, source);
}
function permissionObjectProblem(permission) {
    if (permission === undefined)
        return undefined;
    if (!isRecord(permission))
        return `${PERMISSION_KEY} is not an object, so nothing can be added to it`;
    for (const [tool, value] of Object.entries(permission)) {
        if (typeof value === 'string') {
            if (!isEffect(value))
                return `${PERMISSION_KEY}.${tool} is not a permission rule`;
            continue;
        }
        if (!isRecord(value))
            return `${PERMISSION_KEY}.${tool} is not a permission rule`;
        for (const effect of Object.values(value)) {
            if (!isEffect(effect))
                return `${PERMISSION_KEY}.${tool} is not a permission rule`;
        }
    }
    return undefined;
}
function entriesOf(value) {
    if (typeof value === 'string') {
        return isEffect(value) ? [{ resource: '*', effect: value }] : [];
    }
    return Object.entries(value).flatMap(([resource, effect]) => (isEffect(effect) ? [{ resource, effect }] : []));
}
function desiredRules(allow) {
    const rules = [];
    for (const line of allow) {
        const parsed = parseRuleLine(line);
        if (parsed === undefined)
            return { ok: false, problem: 'an allow rule is not in the form tool(resource)' };
        rules.push({ ...parsed, line: ruleText(parsed) });
    }
    return { ok: true, value: rules };
}
/**
 * Where a new tool key's allow values belong in the legacy `permission` object's key list: the first key whose deny
 * overlaps one of `resources`, so the new key goes before it and the person's later deny keeps winning.
 */
function firstOverlappingDenyIndex(tools, tool, resources) {
    const action = canonicalTool(tool);
    for (let index = 0; index < tools.length; index += 1) {
        const pair = tools[index];
        if (pair === undefined)
            continue;
        const [existingTool, raw] = pair;
        if (!actionsOverlap(canonicalTool(existingTool), action))
            continue;
        const entries = typeof raw === 'string' ? entriesOf(raw) : isRecord(raw) ? entriesOf(raw) : [];
        const overlaps = entries.some((entry) => entry.effect === DENY && resources.some((resource) => patternsOverlap(entry.resource, resource)));
        if (overlaps)
            return index;
    }
    return -1;
}
/**
 * Why an earlier key in the legacy `permission` object stops an allow for `tool` and `resource` being written into an
 * existing key: the earlier key's overlapping deny, or undefined when its keys hold none.
 */
function earlierDenyReason(tools, tool, resource) {
    const action = canonicalTool(tool);
    for (const [existingTool, raw] of tools) {
        if (!actionsOverlap(canonicalTool(existingTool), action))
            continue;
        const entries = typeof raw === 'string' ? entriesOf(raw) : isRecord(raw) ? entriesOf(raw) : [];
        const deny = entries.find((entry) => entry.effect === DENY && patternsOverlap(entry.resource, resource));
        if (deny !== undefined) {
            return `the earlier permission key ${JSON.stringify(existingTool)} denies ${JSON.stringify(deny.resource)} (the last matching rule wins, so writing this allow would override your deny)`;
        }
    }
    return undefined;
}
/**
 * Plans the legacy `permission` object's allow-only rewrite: keeps the person's keys in their order, merges new allows
 * into an existing key before that key's first deny, places a new key before the first key holding an overlapping deny,
 * and leaves out every allow an earlier key's deny, or a deny of the same resource in the key, would override.
 */
function planLegacyWrite(settings, allow) {
    const current = settings[PERMISSION_KEY];
    const problem = permissionObjectProblem(current);
    if (problem !== undefined)
        return { ok: false, problem };
    const desired = desiredRules(allow);
    if (!desired.ok)
        return desired;
    const permission = isRecord(current) ? current : {};
    const counts = new Map();
    const order = new Map();
    for (const rule of desired.value) {
        const byTool = counts.get(rule.tool) ?? new Map();
        byTool.set(rule.resource, (byTool.get(rule.resource) ?? 0) + 1);
        counts.set(rule.tool, byTool);
        const resources = order.get(rule.tool) ?? [];
        if (!resources.includes(rule.resource))
            resources.push(rule.resource);
        order.set(rule.tool, resources);
    }
    const leftOut = [];
    const leftOutNames = new Set();
    const leaveOut = (rule, reason) => {
        if (leftOutNames.has(rule))
            return;
        leftOutNames.add(rule);
        leftOut.push({ rule, reason });
    };
    const nextTools = [];
    const seenTools = new Set();
    for (const [tool, raw] of Object.entries(permission)) {
        seenTools.add(tool);
        const entries = typeof raw === 'string' ? entriesOf(raw) : isRecord(raw) ? entriesOf(raw) : [];
        const remaining = new Map(counts.get(tool) ?? []);
        const kept = [];
        let removed = false;
        for (const entry of entries) {
            if (entry.effect === ALLOW) {
                const left = remaining.get(entry.resource) ?? 0;
                if (left > 0) {
                    remaining.set(entry.resource, left - 1);
                    kept.push(entry);
                }
                else {
                    removed = true;
                }
            }
            else {
                kept.push(entry);
            }
        }
        const wantedOrder = order.get(tool) ?? [];
        const additions = [];
        for (const resource of wantedOrder) {
            const left = remaining.get(resource) ?? 0;
            if (left <= 0)
                continue;
            const rule = `${canonicalTool(tool)}(${resource})`;
            const earlier = earlierDenyReason(nextTools, tool, resource);
            if (earlier !== undefined) {
                leaveOut(rule, earlier);
                continue;
            }
            if (kept.some((entry) => entry.effect === DENY && entry.resource === resource)) {
                leaveOut(rule, `the permission key ${JSON.stringify(tool)} already denies ${JSON.stringify(resource)}`);
                continue;
            }
            for (let count = 0; count < left; count += 1)
                additions.push({ resource, effect: ALLOW });
        }
        if (!removed && additions.length === 0) {
            nextTools.push([tool, raw]);
            continue;
        }
        const firstDeny = kept.findIndex((entry) => entry.effect === DENY);
        const at = firstDeny === -1 ? kept.length : firstDeny;
        const merged = [...kept.slice(0, at), ...additions, ...kept.slice(at)];
        if (merged.length > 0) {
            nextTools.push([tool, Object.fromEntries(merged.map((entry) => [entry.resource, entry.effect]))]);
        }
    }
    for (const [tool, resources] of order) {
        if (seenTools.has(tool))
            continue;
        const value = Object.fromEntries(resources.map((resource) => [resource, ALLOW]));
        const at = firstOverlappingDenyIndex(nextTools, tool, resources);
        if (at === -1)
            nextTools.push([tool, value]);
        else
            nextTools.splice(at, 0, [tool, value]);
        seenTools.add(tool);
    }
    const next = { ...settings, [PERMISSION_KEY]: Object.fromEntries(nextTools) };
    carrySource(settings, next);
    return { ok: true, value: { next, leftOut } };
}
function writeAllow(settings, allow) {
    const format = permissionFormatFor(undefined);
    if (format !== 'legacy') {
        return { ok: false, problem: 'the v2 permissions writer is not built yet' };
    }
    const planned = planLegacyWrite(settings, allow);
    return planned.ok ? { ok: true, value: planned.value.next } : planned;
}
function leftOutAllowRules(settings, allow) {
    if (permissionFormatFor(undefined) !== 'legacy')
        return [];
    const planned = planLegacyWrite(settings, allow);
    return planned.ok ? planned.value.leftOut : [];
}
function prefixAllowRules(prefix) {
    return [`bash(${prefix} *)`];
}
const ALLOW_GRAMMAR = {
    toolClass(rule) {
        const parsed = parseRuleLine(rule);
        return parsed === undefined ? 'unreadable' : canonicalTool(parsed.tool);
    },
    wide(rule) {
        const parsed = parseRuleLine(rule);
        if (parsed === undefined)
            return true;
        return parsed.resource === '*' || (canonicalTool(parsed.tool) === 'bash' && /(?:^|\s)\*$/u.test(parsed.resource));
    },
    normal(rule) {
        const parsed = parseRuleLine(rule);
        return parsed === undefined ? rule.trim() : ruleText({ tool: parsed.tool, resource: parsed.resource });
    },
    covering() {
        return [];
    },
};
const READ_DENY_LINES = [
    'read(*.env)',
    'read(*.env.*)',
    'read(*secrets.yaml)',
    'read(*.npmrc)',
    'read(*.ssh/id_*)',
    'read(*.aws/credentials)',
    'read(*.kube/config)',
    'read(*.docker/config.json)',
    'read(*.git-credentials)',
    'read(*.pem)',
    'read(*.key)',
];
const SHELL_DENY_LINES = ['bash(env *)', 'bash(printenv*)'];
function ghHostsDenyLine(platform) {
    return platform === 'win32' ? 'read(*GitHub CLI/hosts.yml)' : 'read(*.config/gh/hosts.yml)';
}
function denyLines(platform, _userHome) {
    return [EXECUTE_LINE, ...READ_DENY_LINES, ghHostsDenyLine(platform), ...SHELL_DENY_LINES];
}
function permissionObjectOf(lines, effect) {
    const tools = new Map();
    for (const line of lines) {
        const parsed = parseRuleLine(line);
        if (parsed === undefined)
            continue;
        const entries = tools.get(parsed.tool) ?? [];
        if (!entries.some(([resource]) => resource === parsed.resource))
            entries.push([parsed.resource, effect]);
        tools.set(parsed.tool, entries);
    }
    return Object.fromEntries([...tools].map(([tool, entries]) => [tool, Object.fromEntries(entries)]));
}
/** What the person is told about denying Code Mode's `execute` tool, in the doctor's how-to and the setup note. */
export const CODE_MODE_DENY_NOTICE = 'Denying execute changes how the agent works: OpenCode removes Code Mode (the execute and search tools) and lists the ' +
    "catalog's tools directly, because a nested Code Mode call to a plugin tool does not reach permission.evaluate.";
function howToAdd(file, lines) {
    const snippet = JSON.stringify(permissionObjectOf(lines, DENY));
    const execute = lines.some((line) => parseRuleLine(line)?.tool === 'execute');
    const why = `OpenCode 2.5.1 enforces the legacy ${PERMISSION_KEY} object and ignores the ${PERMISSIONS_KEY} list, so paste this block into ` +
        `the top-level ${PERMISSION_KEY} object of ${file} yourself, in the scope that loads last after your own rules ` +
        `(a later rule that matches the same action and resource, including an agent rule, overrides a deny): ${snippet}`;
    return execute ? `${why} ${CODE_MODE_DENY_NOTICE}` : why;
}
function blockEffect(effect) {
    if (effect === DENY)
        return 'deny';
    return effect === ASK ? 'ask' : undefined;
}
function ruleReachesShell(rule, program) {
    if (canonicalTool(rule.tool) !== 'bash')
        return false;
    const resource = rule.resource.trim();
    if (resource === '*')
        return true;
    const first = resource.split(/\s/u)[0] ?? '';
    const pattern = first
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&'))
        .join('.*');
    return new RegExp(`^${pattern}$`, 'iu').test(program);
}
function blockRulesOf(settings, program) {
    const permission = settings[PERMISSION_KEY];
    if (!isRecord(permission))
        return [];
    const rules = [];
    for (const [rawTool, value] of Object.entries(permission)) {
        const tool = canonicalTool(rawTool);
        const entries = typeof value === 'string' ? entriesOf(value) : isRecord(value) ? entriesOf(value) : [];
        for (const entry of entries) {
            const effect = blockEffect(entry.effect);
            const rule = { tool, resource: entry.resource };
            if (effect !== undefined && ruleReachesShell(rule, program)) {
                rules.push({ setting: `${PERMISSION_KEY}.${rawTool}`, rule: ruleText(rule), effect });
            }
        }
    }
    return rules;
}
function ancestorFolders(path, project) {
    const folders = [];
    for (let folder = path.normalize(project);; folder = path.dirname(folder)) {
        folders.unshift(folder);
        if (path.dirname(folder) === folder)
            return folders;
    }
}
function systemConfigFolder(env, platform, path) {
    if (platform === 'darwin')
        return '/Library/Application Support/opencode';
    if (platform === 'win32') {
        const programData = env['ProgramData']?.trim();
        return path.join(programData !== undefined && programData !== '' ? programData : 'C:\\ProgramData', 'opencode');
    }
    return '/etc/opencode';
}
function denyRulesOf(env, platform, paths) {
    const path = platform === 'win32' ? win32 : posix;
    const filesIn = (folder) => [
        { kind: 'file', loads: 'always', path: path.join(folder, 'opencode.json') },
        { kind: 'file', loads: 'always', path: path.join(folder, 'opencode.jsonc') },
    ];
    return {
        places: (userHome, project) => {
            const folders = ancestorFolders(path, project);
            const explicit = env['OPENCODE_CONFIG']?.trim();
            return [
                ...filesIn(paths.home(userHome)),
                ...(explicit !== undefined && explicit !== '' ? [{ kind: 'file', loads: 'always', path: path.normalize(explicit) }] : []),
                ...folders.flatMap((folder) => filesIn(folder)),
                ...folders.flatMap((folder) => filesIn(path.join(folder, '.opencode'))),
                ...filesIn(systemConfigFolder(env, platform, path)),
            ];
        },
        unreadableDropsAll: false,
        read: (text) => {
            const parsed = parseJsoncObject(text);
            return parsed.ok ? { ok: true, value: readSettings(parsed.value).deny } : { ok: false, problem: parsed.problem };
        },
        effective: effectiveDenyLines,
        addTo: (userHome) => paths.userSettings(userHome),
        howToAdd,
        blockRules: (text, program) => {
            const parsed = parseJsoncObject(text);
            return parsed.ok ? { ok: true, value: blockRulesOf(parsed.value, program) } : { ok: false, problem: parsed.problem };
        },
    };
}
function settingsDocument(paths) {
    return {
        path: (userHome) => paths.userSettings(userHome),
        backupName: BACKUP_NAME,
        backupExtension: '.json',
        parse: parseJsoncSettings,
        format: formatJsoncSettings,
    };
}
/** The permissions port of the OpenCode adapter, over the person's `opencode.json(c)` files. */
export function opencodePermissions(deps, paths) {
    return {
        document: settingsDocument(paths),
        allowSetting: `${PERMISSION_KEY} allow rules`,
        denySetting: `${PERMISSION_KEY} deny rule`,
        read: readSettings,
        denyLines,
        denyRules: denyRulesOf(deps.env, deps.platform, paths),
        writeAllow,
        leftOutAllowRules,
        prefixAllowRules,
        allowGrammar: ALLOW_GRAMMAR,
        routes: undefined,
        programPins: undefined,
        bypassFiles: undefined,
        blockRules: blockRulesOf,
    };
}
