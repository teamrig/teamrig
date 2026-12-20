var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from "../../../../plugin-api/index.js";
import { bridgePluginSource } from "../plugin-writer.js";
import { buildRouting } from "../routing.js";
/** The fake launcher written at each entry the routing names: it logs its argv, reads its mode and answers it. */
const LAUNCHER = String.raw `const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const here = __dirname;
const mode = JSON.parse(readFileSync(join(here, "mode.json"), "utf8"));
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  appendFileSync(join(here, "calls.log"), JSON.stringify({ argv: process.argv.slice(2), input: input.length, payload: input }) + "\n");
  if (mode.kind === "exit") process.exit(mode.code);
  if (mode.kind === "hang") { setTimeout(() => {}, 60000); return; }
  if (mode.kind === "slow") { setTimeout(() => { process.stdout.write(JSON.stringify(mode.reply)); process.exit(0); }, mode.ms); return; }
  if (mode.kind === "raw") { process.stdout.write(mode.text); process.exit(0); }
  if (mode.kind === "reply") { process.stdout.write(JSON.stringify(mode.reply)); process.exit(0); }
  process.exit(0);
});
`;
function isGeneratedPlugin(value) {
    if (!isRecord(value))
        return false;
    const entry = value['default'];
    return isRecord(entry) && typeof entry['setup'] === 'function';
}
/** One command line in a source shaped as the shipped hooks file. */
export function command(entry, ...args) {
    return { type: 'command', command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/dist/cli/${entry}`, ...args, '--host', 'claude-code'], timeout: 1 };
}
/** A small source covering each route a behaviour spec needs. */
export const BRIDGE_SOURCE_FIXTURE = {
    hooks: {
        SessionStart: [{ hooks: [command('main.js', 'hook', 'session-start'), command('main.js', 'hook', 'restore-track')] }],
        SubagentStart: [{ hooks: [command('main.js', 'hook', 'subagent-start')] }],
        UserPromptSubmit: [{ hooks: [command('main.js', 'hook', 'inbox-reminder')] }],
        Stop: [{ hooks: [command('main.js', 'hook', 'stop')] }],
        PermissionRequest: [{ hooks: [command('main.js', 'hook', 'prompt-refuse')] }],
        PreToolUse: [
            { matcher: 'Bash|PowerShell', hooks: [command('guard-main.js', 'hook', 'guards', 'push-guard')] },
            { matcher: 'Read|Grep', hooks: [command('guard-main.js', 'hook', 'secret-guard')] },
            { matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [command('guard-main.js', 'hook', 'secret-guard')] },
            { matcher: 'Agent|Task', hooks: [command('guard-main.js', 'hook', 'helper-gate')] },
        ],
        PostToolUse: [
            { matcher: 'Bash|PowerShell', hooks: [command('main.js', 'hook', 'after', 'secret-redact')] },
            { hooks: [command('main.js', 'hook', 'tool-end')] },
        ],
        PostToolUseFailure: [
            { matcher: 'Bash|PowerShell', hooks: [command('main.js', 'hook', 'missing-cli')] },
            { hooks: [command('main.js', 'hook', 'tool-end')] },
        ],
    },
};
/** Long enough for a real Node child to start and answer on a host running every core at once. */
export const ANSWER_TIMEOUT_MS = 60_000;
function lines(file) {
    if (!existsSync(file))
        return [];
    return readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .flatMap((line) => {
        try {
            const value = JSON.parse(line);
            return isRecord(value) ? [value] : [];
        }
        catch {
            return [];
        }
    });
}
/**
 * Writes the generated plugin and a fake launcher into a temp folder, imports the plugin with a fake context, and
 * answers each hook the plugin registered. The launcher is real Node and reads its mode file, so the plugin's spawn,
 * timeout, tree kill and reply mapping run as they do under OpenCode.
 */
export async function startHarness(options = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'teamrig-opencode-'));
    const root = join(dir, 'teamrig');
    const cli = join(root, 'dist', 'cli');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'main.js'), LAUNCHER);
    writeFileSync(join(cli, 'guard-main.js'), LAUNCHER);
    writeFileSync(join(cli, 'mode.json'), JSON.stringify({ kind: 'reply', reply: { context: 'ok' } }));
    const source = options.source ?? BRIDGE_SOURCE_FIXTURE;
    const routing = buildRouting(source, root);
    if (routing === undefined) {
        rmSync(dir, { recursive: true, force: true });
        throw new Error('the test source has no route');
    }
    const hookTimeoutMs = options.hookTimeoutMs ?? ANSWER_TIMEOUT_MS;
    const bridge = {
        node: options.node ?? process.execPath,
        root,
        dir,
        routing,
        logMaxBytes: options.logMaxBytes ?? 4096,
        timeouts: { guardMs: hookTimeoutMs, textMs: hookTimeoutMs, toolEndMs: hookTimeoutMs },
    };
    const file = join(dir, 'index.ts');
    writeFileSync(file, bridgePluginSource(bridge));
    if (options.initialStamp !== undefined)
        writeFileSync(join(dir, 'load-stamp.json'), options.initialStamp);
    const hooks = new Map();
    const synthetic = [];
    const queue = [...(options.events ?? [])];
    let wake;
    const pushEvent = (event) => {
        queue.push(event);
        wake?.();
        wake = undefined;
    };
    const ctx = {
        app: { version: '2.5.1' },
        location: { directory: '/work/app' },
        event: {
            subscribe: async function* () {
                for (;;) {
                    while (queue.length > 0) {
                        const next = queue.shift();
                        if (next === undefined)
                            break;
                        yield next;
                    }
                    await new Promise((resolve) => {
                        wake = resolve;
                    });
                }
            },
        },
        session: {
            hook: (name, fn) => hooks.set(name, fn),
            synthetic: async (input) => {
                synthetic.push(input);
            },
        },
        tool: { hook: (name, fn) => hooks.set(name, fn) },
        permission: { hook: (name, fn) => hooks.set(`permission.${name}`, fn) },
    };
    const module = await import(__rewriteRelativeImportExtension(`${pathToFileURL(file).href}?v=${Date.now()}`));
    if (!isGeneratedPlugin(module))
        throw new Error('the generated plugin did not load');
    const stop = await module.default.setup(ctx);
    // Let the event subscription deliver any events before a spec calls a hook.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return {
        dir,
        root,
        hooks,
        synthetic,
        mode: (mode) => writeFileSync(join(cli, 'mode.json'), JSON.stringify(mode)),
        calls: () => lines(join(cli, 'calls.log')).map((line) => ({ argv: Array.isArray(line['argv']) ? line['argv'].filter((word) => typeof word === 'string') : [], input: typeof line['input'] === 'number' ? line['input'] : 0, payload: typeof line['payload'] === 'string' ? line['payload'] : '' })),
        stamp: () => {
            try {
                const value = JSON.parse(readFileSync(join(dir, 'load-stamp.json'), 'utf8'));
                return isRecord(value) ? value : undefined;
            }
            catch {
                return undefined;
            }
        },
        misses: () => lines(join(dir, 'misses.jsonl')),
        timings: () => lines(join(dir, 'timings.jsonl')),
        run: async (name, event, ...rest) => {
            const hook = hooks.get(name);
            if (hook === undefined)
                throw new Error(`the plugin registered no ${name} hook`);
            return hook(event, ...rest);
        },
        pushEvent,
        cleanup: () => {
            stop?.();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}
