import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../../../../plugin-api/index.ts';
import { bridgePluginSource, type BridgeOptions } from '../plugin-writer.ts';
import { buildRouting } from '../routing.ts';

/** The fake launcher written at each entry the routing names: it logs its argv, reads its mode and answers it. */
const LAUNCHER = String.raw`const { appendFileSync, readFileSync } = require("node:fs");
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

export type FakeHook = (...args: readonly unknown[]) => Promise<unknown> | unknown;

export interface FakeEvent {
  readonly type: string;
  readonly data?: Record<string, unknown>;
}

export interface FakeContext {
  readonly app: { readonly version: string };
  readonly location: { readonly directory: string };
  readonly event: { subscribe(options: { signal: AbortSignal }): AsyncIterable<FakeEvent> };
  readonly session: {
    hook(name: string, fn: FakeHook): void;
    synthetic(input: { readonly sessionID: string; readonly text: string }): Promise<void>;
  };
  readonly tool: { hook(name: string, fn: FakeHook): void };
  readonly permission: { hook(name: string, fn: FakeHook): void };
}

interface GeneratedPlugin {
  setup(ctx: FakeContext): Promise<(() => void) | undefined>;
}

function isGeneratedPlugin(value: unknown): value is { readonly default: GeneratedPlugin } {
  if (!isRecord(value)) return false;
  const entry = value['default'];
  return isRecord(entry) && typeof entry['setup'] === 'function';
}

/** One command line in a source shaped as the shipped hooks file. */
export function command(entry: string, ...args: string[]): Record<string, unknown> {
  return { type: 'command', command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/dist/cli/${entry}`, ...args, '--host', 'claude-code'], timeout: 1 };
}

/** A small source covering each route a behaviour spec needs. */
export const BRIDGE_SOURCE_FIXTURE: Record<string, unknown> = {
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

export interface Harness {
  readonly dir: string;
  readonly root: string;
  readonly hooks: ReadonlyMap<string, FakeHook>;
  readonly synthetic: readonly unknown[];
  readonly mode: (mode: Record<string, unknown>) => void;
  readonly calls: () => readonly { readonly argv: readonly string[]; readonly input: number; readonly payload: string }[];
  readonly stamp: () => Record<string, unknown> | undefined;
  readonly misses: () => readonly Record<string, unknown>[];
  readonly timings: () => readonly Record<string, unknown>[];
  readonly run: (name: string, event: Record<string, unknown>, ...rest: readonly unknown[]) => Promise<unknown>;
  readonly pushEvent: (event: FakeEvent) => void;
  readonly cleanup: () => void;
}

export interface HarnessOptions {
  readonly node?: string;
  readonly logMaxBytes?: number;
  /** The judged calls a session keeps; each one a spec fills costs a real Node start, so a spec of the bound sets it low. */
  readonly maxJudged?: number;
  readonly source?: unknown;
  readonly events?: readonly FakeEvent[];
  /** A load stamp written before the plugin loads, to prove a newer format is not overwritten. */
  readonly initialStamp?: string;
  /**
   * The plugin's limit on each hook call, in milliseconds. The default is far past any real launcher's start, so a
   * host loaded by a full check never turns an answering call into a refusal; only a spec of the timeout sets it low.
   */
  readonly hookTimeoutMs?: number;
}

/** Long enough for a real Node child to start and answer on a host running every core at once. */
export const ANSWER_TIMEOUT_MS = 60_000;

function lines(file: string): readonly Record<string, unknown>[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        const value: unknown = JSON.parse(line);
        return isRecord(value) ? [value] : [];
      } catch {
        return [];
      }
    });
}

/**
 * Writes the generated plugin and a fake launcher into a temp folder, imports the plugin with a fake context, and
 * answers each hook the plugin registered. The launcher is real Node and reads its mode file, so the plugin's spawn,
 * timeout, tree kill and reply mapping run as they do under OpenCode.
 */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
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
  const bridge: BridgeOptions = {
    node: options.node ?? process.execPath,
    root,
    dir,
    routing,
    logMaxBytes: options.logMaxBytes ?? 4096,
    ...(options.maxJudged === undefined ? {} : { maxJudged: options.maxJudged }),
    timeouts: { guardMs: hookTimeoutMs, textMs: hookTimeoutMs, toolEndMs: hookTimeoutMs },
  };
  const file = join(dir, 'index.ts');
  writeFileSync(file, bridgePluginSource(bridge));
  if (options.initialStamp !== undefined) writeFileSync(join(dir, 'load-stamp.json'), options.initialStamp);
  const hooks = new Map<string, FakeHook>();
  const synthetic: unknown[] = [];
  const queue: FakeEvent[] = [...(options.events ?? [])];
  let wake: (() => void) | undefined;
  const pushEvent = (event: FakeEvent): void => {
    queue.push(event);
    wake?.();
    wake = undefined;
  };
  const ctx: FakeContext = {
    app: { version: '2.5.1' },
    location: { directory: '/work/app' },
    event: {
      subscribe: async function* (): AsyncIterable<FakeEvent> {
        for (;;) {
          while (queue.length > 0) {
            const next = queue.shift();
            if (next === undefined) break;
            yield next;
          }
          await new Promise<void>((resolve) => {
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
  const module: unknown = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
  if (!isGeneratedPlugin(module)) throw new Error('the generated plugin did not load');
  const stop = await module.default.setup(ctx);
  // Let the event subscription deliver any events before a spec calls a hook.
  await new Promise((resolve) => setTimeout(resolve, 5));
  return {
    dir,
    root,
    hooks,
    synthetic,
    mode: (mode) => writeFileSync(join(cli, 'mode.json'), JSON.stringify(mode)),
    calls: () => lines(join(cli, 'calls.log')).map((line) => ({ argv: Array.isArray(line['argv']) ? line['argv'].filter((word): word is string => typeof word === 'string') : [], input: typeof line['input'] === 'number' ? line['input'] : 0, payload: typeof line['payload'] === 'string' ? line['payload'] : '' })),
    stamp: () => {
      try {
        const value: unknown = JSON.parse(readFileSync(join(dir, 'load-stamp.json'), 'utf8'));
        return isRecord(value) ? value : undefined;
      } catch {
        return undefined;
      }
    },
    misses: () => lines(join(dir, 'misses.jsonl')),
    timings: () => lines(join(dir, 'timings.jsonl')),
    run: async (name, event, ...rest) => {
      const hook = hooks.get(name);
      if (hook === undefined) throw new Error(`the plugin registered no ${name} hook`);
      return hook(event, ...rest);
    },
    pushEvent,
    cleanup: () => {
      stop?.();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
