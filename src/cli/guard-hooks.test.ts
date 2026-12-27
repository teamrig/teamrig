import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { toolCallShape } from '../adapters/hosts/claude-code/tool-call.ts';
import { DEFAULT_GUARDS } from '../config/defaults.ts';
import { CONFIG_LIMITS } from '../config/limits.ts';
import { isRecord, isStringArray } from '../core/guards.ts';
import { ANSWER_LIMIT_FLAG, GUARD_HOOKS, GUARD_SET_HOOK, guardLimitMs, SET_GUARDS } from './guard-runner.ts';

const RUNNER = '${CLAUDE_PLUGIN_ROOT}/dist/cli/guard-main.js';
const CLI = '${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js';

/** The PreToolUse hooks that can refuse a call, so they run under the fail-closed runner: a crash must block the call. */
const WRAPPED = GUARD_HOOKS;

/**
 * The PreToolUse hooks that may fail open but run in the runner's set beside the guards, one process per call (T5821),
 * each with why: in a set, their throw gives no answer (hook-guard-set.ts `pass` members), as they print nothing alone.
 */
const SET_ONLY: ReadonlyMap<string, string> = new Map([
  ['readonly-allow', 'an allow hook: when it fails, the call falls back to the permission rules'],
  ['route-allow', "an allow hook: when it fails, the call gets Claude Code's own check"],
  ['sandbox-writer', 'runs only in a set, after every guard passed the call; its throw refuses the call there'],
]);

/** The PreToolUse hooks left on the plain CLI, each with why failing open is its safe side. */
const UNWRAPPED: ReadonlyMap<string, string> = new Map([['tab-status', 'paints the tab title; it never answers for a call']]);

/** Claude Code's own tools by name: one it adds joins this list, and the shell tools below when it runs a command line. */
const CLAUDE_TOOLS = [
  'Agent', 'AskUserQuestion', 'Bash', 'CronCreate', 'CronDelete', 'CronList', 'Edit', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree',
  'Glob', 'Grep', 'Monitor', 'MultiEdit', 'NotebookEdit', 'PowerShell', 'Read', 'ScheduleWakeup', 'SendMessage', 'Skill', 'Task', 'TaskStop',
  'ToolSearch', 'WebFetch', 'WebSearch', 'Workflow', 'Write',
] as const;

/** Those of {@link CLAUDE_TOOLS} that hand a shell the text the model wrote. */
const CLAUDE_SHELL_TOOLS: readonly string[] = ['Bash', 'Monitor', 'PowerShell'];

/** The guards that read a command line, which every shell tool gets. */
const SHELL_GUARDS = ['push-guard', 'package-guard', 'secret-guard', 'db-write-guard', 'exec-guard', 'pass-record-guard', 'install-guard', 'service-role-guard'];

/** Node.js starting and loading the runner before its time limit starts counting: long, as a loaded host needs many seconds for it. */
const START_MARGIN_MS = 20_000;

interface ManifestHook {
  readonly event: string;
  readonly matcher: string | undefined;
  readonly script: string;
  readonly name: string;
  /** The words after the script, as the runner reads them. */
  readonly line: readonly string[];
  /** The guards it runs: those a `hook guards` set names, else its one hook. */
  readonly guards: readonly string[];
  /** Claude Code's timeout for the hook, in seconds. */
  readonly timeout: number | undefined;
}

/** Every exec-form hook of the plugin's hooks.json, with the script it runs and the hook name it passes. */
async function manifestHooks(): Promise<ManifestHook[]> {
  const manifest: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
  const events = isRecord(manifest) ? manifest['hooks'] : undefined;
  if (!isRecord(events)) {
    throw new Error('hooks.json has no "hooks" object');
  }
  const found: ManifestHook[] = [];
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) {
      throw new Error(`hooks.json: ${event} is not a list`);
    }
    for (const group of groups) {
      const hooks = isRecord(group) ? group['hooks'] : undefined;
      const matcher = isRecord(group) && typeof group['matcher'] === 'string' ? group['matcher'] : undefined;
      if (!Array.isArray(hooks)) {
        throw new Error(`hooks.json: a ${event} entry has no "hooks" list`);
      }
      for (const hook of hooks) {
        const args = isRecord(hook) ? hook['args'] : undefined;
        if (!isRecord(hook) || !isStringArray(args)) {
          throw new Error(`hooks.json: a ${event} hook has no "args" list`);
        }
        const [script = '', ...line] = args;
        const [, name = '', ...after] = line;
        const end = after.findIndex((word) => word.startsWith('--'));
        const guards = name === GUARD_SET_HOOK ? (end === -1 ? after : after.slice(0, end)) : [name];
        const timeout = hook['timeout'];
        found.push({ event, matcher, script, name, line, guards, timeout: typeof timeout === 'number' ? timeout : undefined });
      }
    }
  }
  return found;
}

describe("the plugin's hooks.json and the guard runner", () => {
  it('runs every PreToolUse hook that can refuse a call through the runner, and the rest through the plain CLI', async () => {
    const preToolUse = (await manifestHooks()).filter(({ event }) => event === 'PreToolUse');
    for (const { name, script, guards } of preToolUse) {
      for (const guard of guards) {
        if (WRAPPED.has(guard)) {
          assert.equal(script, RUNNER, `${guard} can refuse a call, so it must run through the fail-closed runner`);
        } else if (SET_ONLY.has(guard)) {
          assert.equal(name, GUARD_SET_HOOK, `${guard} may fail open, so it runs only in a set, where its throw gives no answer`);
          assert.equal(script, RUNNER, guard);
        } else {
          assert.ok(UNWRAPPED.has(guard), `the PreToolUse hook ${guard} is not classified: add it to WRAPPED, or to UNWRAPPED with why it may fail open`);
          assert.equal(name, guard, `${guard} may fail open, so it runs in no set of guards`);
          assert.equal(script, CLI, guard);
        }
      }
    }
    const names = new Set(preToolUse.flatMap(({ guards }) => guards));
    assert.deepEqual([...WRAPPED, ...SET_ONLY.keys(), ...UNWRAPPED.keys()].filter((name) => !names.has(name)), [], 'a classified hook is gone from hooks.json');
  });

  it("gives each wrapped guard a Claude Code timeout past the runner's limit, so the runner's answer comes first", async () => {
    const wrapped = (await manifestHooks()).filter(({ script }) => script === RUNNER);
    assert.ok(new Set(wrapped.flatMap(({ guards }) => guards)).size >= WRAPPED.size);
    for (const { name, line, timeout } of wrapped) {
      assert.ok(timeout !== undefined && timeout * 1000 >= guardLimitMs(line) + START_MARGIN_MS, `${name}: timeout ${String(timeout)} s`);
    }
  });

  it('gives each wrapped guard 90 s to answer, as guards on a loaded host gave none in 48 s (T7817)', async () => {
    const wrapped = (await manifestHooks()).filter(({ script }) => script === RUNNER);
    for (const { name, line } of wrapped) {
      assert.ok(line.includes(ANSWER_LIMIT_FLAG), `${name} names its answer limit`);
      assert.equal(guardLimitMs(line), 90_000, name);
    }
  });

  it('bounds guards.answerSeconds by the limit the hook lines carry, and leaves it whole when unset (T7817)', async () => {
    const wrapped = (await manifestHooks()).filter(({ script }) => script === RUNNER);
    for (const { name, line } of wrapped) {
      assert.equal(CONFIG_LIMITS.guardAnswerSeconds.max * 1_000, guardLimitMs(line), name);
    }
    assert.equal(DEFAULT_GUARDS.answerSeconds, CONFIG_LIMITS.guardAnswerSeconds.max);
  });

  it('gives every tab-status entry the 60 second timeout the other plain hooks have, but 15 as a tab closes (T7817)', async () => {
    const entries = (await manifestHooks()).filter(({ name }) => name === 'tab-status');
    assert.ok(entries.length > 0);
    for (const { event, timeout } of entries) {
      assert.equal(timeout, event === 'SessionEnd' ? 15 : 60, `${event}: timeout ${String(timeout)} s`);
    }
  });

  it("allows through the runner exactly the hooks hooks.json runs through it (T3069), the set-only ones only in a set (T5821)", async () => {
    const runners = (await manifestHooks()).filter(({ script }) => script === RUNNER);
    const run = new Set(runners.flatMap(({ guards }) => guards));
    assert.deepEqual([...run].sort(), [...new Set([...GUARD_HOOKS, ...SET_GUARDS])].sort());
    const alone = new Set(runners.filter(({ name }) => name !== GUARD_SET_HOOK).map(({ name }) => name));
    assert.deepEqual([...SET_ONLY.keys()].filter((name) => alone.has(name) || GUARD_HOOKS.has(name)), []);
  });

  it('starts one runner process for the PreToolUse hooks of a shell call, where each once started its own (T5553, T5821)', async () => {
    const runners = (await manifestHooks()).filter(({ event, script }) => event === 'PreToolUse' && script === RUNNER);
    const startedOn = (tool: string): readonly string[] => runners.filter(({ matcher }) => (matcher ?? '').split('|').includes(tool)).map(({ name }) => name);
    for (const tool of ['Bash', 'PowerShell', 'Monitor', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
      assert.deepEqual(startedOn(tool), [GUARD_SET_HOOK], tool);
    }
    assert.deepEqual(startedOn('Read'), ['secret-guard']);
    assert.deepEqual(startedOn('AskUserQuestion'), ['picker-guard']);
  });

  it('runs each guard once on a tool call: no guard sits both in a set and in another entry on the same tool (T5553)', async () => {
    const runners = (await manifestHooks()).filter(({ event, script }) => event === 'PreToolUse' && script === RUNNER);
    for (const tool of ['Bash', 'PowerShell', 'Monitor', 'Read', 'Grep', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'SendMessage', 'Agent', 'AskUserQuestion']) {
      const guards = runners.filter(({ matcher }) => (matcher ?? '').split('|').includes(tool)).flatMap(({ guards: named }) => named);
      assert.equal(new Set(guards).size, guards.length, `${tool}: ${guards.join(', ')}`);
    }
  });

  it('runs on a Monitor call every guard a shell call gets, and no hook that answers in the person’s place (T7670)', async () => {
    const before = (await manifestHooks()).filter(({ event }) => event === 'PreToolUse');
    const guardsOn = (tool: string): readonly string[] => before.filter(({ matcher }) => (matcher ?? '').split('|').includes(tool)).flatMap(({ guards }) => guards);
    // The picker guard reads a Bash line only for the `cd` compounds Claude Code holds on a prompt.
    const notOnMonitor = new Set([...SET_ONLY.keys(), 'picker-guard']);
    assert.deepEqual(guardsOn('Monitor'), guardsOn('Bash').filter((guard) => !notOnMonitor.has(guard)));
    assert.ok(guardsOn('Monitor').includes('push-guard'));
  });

  it('reads each Claude Code tool that runs shell text as a shell call and runs every shell guard on it, and no other tool so (T7670)', async () => {
    const before = (await manifestHooks()).filter(({ event }) => event === 'PreToolUse');
    const { normalize } = toolCallShape('linux');
    const readAsShell = CLAUDE_TOOLS.filter((tool) => normalize(tool, { command: 'ls' }).kind === 'shell');
    const guarded = CLAUDE_TOOLS.filter((tool) => {
      const guards = new Set(before.filter(({ matcher }) => (matcher ?? '').split('|').includes(tool)).flatMap(({ guards: named }) => named));
      return SHELL_GUARDS.every((guard) => guards.has(guard));
    });
    assert.deepEqual(readAsShell, CLAUDE_SHELL_TOOLS);
    assert.deepEqual(guarded, CLAUDE_SHELL_TOOLS);
  });

  it('uses the runner on PreToolUse hooks only, where a block stops one tool call', async () => {
    const elsewhere = (await manifestHooks()).filter(({ event, script }) => script === RUNNER && event !== 'PreToolUse');
    assert.deepEqual(elsewhere, []);
  });
});
