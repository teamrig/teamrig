import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, recordField } from '../core/guards.ts';
import type { CallRefusal } from '../hooks/call-refusal.ts';
import { CARRY_MAX_AGE_MS } from '../hooks/hook-carry.ts';
import { refusal } from '../hooks/permission.ts';
import type { HookEventName, HookReply } from '../ports/host/index.ts';
import { isUnsupported } from '../ports/host/index.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { replyText, SHIPPED_HOST } from '../testing/host.ts';
import { CliHarness } from '../testing/cli-harness.ts';
import type { ParsedArgs } from './args.ts';
import { writeReply } from './hook-reply.ts';
import { isHookCommand, REPORT_DEADLINE_MS, runHook, type CommandRun, type RefusalReporter } from './hook-run.ts';
import { EXIT, type CliRuntime } from './runtime.ts';

const ARGS: ParsedArgs = { command: 'hook push-guard', positionals: [], flags: new Map<string, string>(), switches: new Set<string>(), rest: [], help: false, common: new Map<string, string>() };

interface Reported {
  readonly input: string;
  readonly refusal: CallRefusal;
}

/** A runtime whose stdin is `input`, counting its reads, and the lines it printed. */
function runtimeOf(input: string): { readonly runtime: CliRuntime; readonly printed: string[]; readonly reads: () => number } {
  const printed: string[] = [];
  let reads = 0;
  const base = new CliHarness().runtime({}, { stdout: (line) => printed.push(line), stderr: () => undefined });
  const runtime: CliRuntime = {
    ...base,
    readStdin: () => {
      reads += 1;
      return Promise.resolve(input);
    },
  };
  return { runtime, printed, reads: () => reads };
}

function recorder(): { readonly report: RefusalReporter; readonly reported: Reported[] } {
  const reported: Reported[] = [];
  return {
    reported,
    report: (_runtime, input, refused) => {
      reported.push({ input, refusal: refused });
      return Promise.resolve();
    },
  };
}

/** A hook that reads its stdin and replies `reply` to the event `on`. */
function hookReplying(reply: HookReply | undefined, on: HookEventName = 'tool-start'): CommandRun {
  return async (_args, runtime) => {
    await runtime.readStdin();
    writeReply(runtime, on, reply);
    return EXIT.ok;
  };
}

/** What the shipped host reads for a refusal before a tool call ran. */
const REFUSED = replyText('tool-start', refusal('no'));

describe('runHook', () => {
  it('reports a refusal with the payload the hook read, reading stdin once', async () => {
    const { runtime, printed, reads } = runtimeOf('{"tool_name":"Bash"}');
    const { report, reported } = recorder();
    const code = await runHook(hookReplying(refusal('no')), ARGS, runtime, report);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(printed, [REFUSED]);
    assert.deepEqual(reported, [{ input: '{"tool_name":"Bash"}', refusal: { event: 'tool-start', reason: 'no' } }]);
    assert.equal(reads(), 1);
  });

  it('reports nothing when the hook passes, only adds context or blocks no tool call', async () => {
    const replies: readonly (readonly [HookReply | undefined, HookEventName])[] = [
      [undefined, 'tool-start'],
      [{ verdict: { kind: 'allow', reason: 'route' } }, 'tool-start'],
      [{ context: 'x' }, 'tool-end'],
      [{ verdict: { kind: 'block', reason: 'a secret' } }, 'prompt'],
      [{ verdict: { kind: 'block', reason: 'finish the task' } }, 'stop'],
    ];
    for (const [reply, on] of replies) {
      const { runtime } = runtimeOf('{}');
      const { report, reported } = recorder();
      await runHook(hookReplying(reply, on), ARGS, runtime, report);
      assert.deepEqual(reported, [], on);
    }
  });

  it('reports the first of two refusals, a refused permission prompt included', async () => {
    const { runtime } = runtimeOf('{}');
    const { report, reported } = recorder();
    const twice: CommandRun = (_args, given) => {
      writeReply(given, 'permission-prompt', refusal('first'));
      writeReply(given, 'tool-start', refusal('second'));
      return Promise.resolve(EXIT.ok);
    };
    await runHook(twice, ARGS, runtime, report);
    assert.deepEqual(reported.map((entry) => entry.refusal), [{ event: 'permission-prompt', reason: 'first' }]);
  });

  it('reports a hook run inside another once, by the inner run alone', async () => {
    const { runtime } = runtimeOf('{}');
    const outer = recorder();
    const inner = recorder();
    const nesting: CommandRun = (args, given) => runHook(hookReplying(refusal('no')), args, given, inner.report);
    await runHook(nesting, ARGS, runtime, outer.report);
    assert.equal(inner.reported.length, 1);
    assert.deepEqual(outer.reported, []);
  });

  it('reads stdin for the report when the hook never did', async () => {
    const { runtime, reads } = runtimeOf('{"a":1}');
    const { report, reported } = recorder();
    const silent: CommandRun = (_args, given) => {
      writeReply(given, 'tool-start', refusal('no'));
      return Promise.resolve(EXIT.ok);
    };
    await runHook(silent, ARGS, runtime, report);
    assert.equal(reported[0]?.input, '{"a":1}');
    assert.equal(reads(), 1);
  });

  it("keeps the hook's answer and exit code when the report throws", async () => {
    const { runtime, printed } = runtimeOf('{}');
    const failing: RefusalReporter = () => Promise.reject(new Error('disk full'));
    const refusing: CommandRun = async (args, given) => {
      await hookReplying(refusal('no'))(args, given);
      return EXIT.refused;
    };
    assert.equal(await runHook(refusing, ARGS, runtime, failing), EXIT.refused);
    assert.deepEqual(printed, [REFUSED]);
  });

  it("returns the hook's answer and exit code at the deadline when the report never settles", async () => {
    const { runtime, printed } = runtimeOf('{}');
    let started = false;
    const hanging: RefusalReporter = () => {
      started = true;
      return new Promise<void>(() => undefined);
    };
    const refusing: CommandRun = async (args, given) => {
      await hookReplying(refusal('no'))(args, given);
      return EXIT.refused;
    };
    const began = Date.now();
    assert.equal(await runHook(refusing, ARGS, runtime, hanging, 50), EXIT.refused);
    assert.ok(Date.now() - began < 2_000, `took ${Date.now() - began} ms`);
    assert.equal(started, true);
    assert.deepEqual(printed, [REFUSED]);
  });

  it('bounds the report well inside the shortest timeout a refusing hook has in hooks.json', async () => {
    const manifest: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
    const hooks = isRecord(manifest) ? recordField(manifest, 'hooks') : undefined;
    const timeouts: number[] = [];
    for (const event of ['PreToolUse', 'PermissionRequest']) {
      const groups = hooks?.[event];
      for (const group of Array.isArray(groups) ? groups : []) {
        const entries = isRecord(group) ? group['hooks'] : undefined;
        for (const entry of Array.isArray(entries) ? entries : []) {
          const timeout = isRecord(entry) ? entry['timeout'] : undefined;
          if (typeof timeout === 'number') {
            timeouts.push(timeout);
          }
        }
      }
    }
    assert.ok(timeouts.length > 0);
    assert.ok(REPORT_DEADLINE_MS * 4 <= Math.min(...timeouts) * 1_000, `${REPORT_DEADLINE_MS} ms against ${Math.min(...timeouts)} s`);
  });

  describe('on a host whose tool-end text goes with the next prompt (T5583)', () => {
    /** The shipped host, its hook bridge declaring that a tool-end reply has no room for text. */
    const CARRYING_HOST: HostSource = (given) => {
      const ports = SHIPPED_HOST(given);
      const { hooks } = ports;
      return isUnsupported(hooks) ? ports : { ...ports, hooks: { ...hooks, toolEndText: 'next-prompt' } };
    };
    /** The shipped host reads only a UUID as a session id. */
    const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const TOOL_END = JSON.stringify({ session_id: SESSION, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
    const PROMPT = JSON.stringify({ session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: 'hi' });

    /** One hook run in `harness` on `host`, fed `input`; what it printed and its exit code. */
    async function run(
      harness: CliHarness,
      input: string,
      hook: CommandRun,
      host: HostSource = CARRYING_HOST,
      mayActOnce: () => boolean = () => true,
    ): Promise<{ readonly printed: string[]; readonly code: number }> {
      const printed: string[] = [];
      const base = harness.runtime({ host, mayActOnce }, { stdout: (line) => printed.push(line), stderr: () => undefined });
      const code = await runHook(hook, ARGS, { ...base, readStdin: () => Promise.resolve(input) }, recorder().report);
      return { printed, code };
    }

    it("gives a tool-end reply's context and notice with the next prompt reply, before its own, once", async () => {
      const harness = new CliHarness();
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed', notice: 'see log' }, 'tool-end'));
      const first = await run(harness, PROMPT, hookReplying({ context: 'team rules' }, 'prompt'));
      assert.deepEqual(first.printed, [replyText('prompt', { context: 'tests failed\n\nteam rules', notice: 'see log' })]);
      const second = await run(harness, PROMPT, hookReplying({ context: 'team rules' }, 'prompt'));
      assert.deepEqual(second.printed, [replyText('prompt', { context: 'team rules' })]);
    });

    it('keeps no text in a run that may not act once, and keeps it once in the run that may (T7732)', async () => {
      const harness = new CliHarness();
      let asked = 0;
      const servedRun = (): boolean => {
        asked += 1;
        return false;
      };
      await run(harness, TOOL_END, hookReplying(undefined, 'tool-end'), CARRYING_HOST, servedRun);
      assert.equal(asked, 0, 'a tool end with no text keeps nothing, so nothing is asked');
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'), CARRYING_HOST, servedRun);
      assert.equal(asked, 1);
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'));
      const { printed } = await run(harness, PROMPT, hookReplying(undefined, 'prompt'));
      assert.deepEqual(printed, [replyText('prompt', { context: 'tests failed' })]);
    });

    it('gives the kept text alone when the prompt hook passes with nothing to say', async () => {
      const harness = new CliHarness();
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-failed'));
      const { printed, code } = await run(harness, PROMPT, hookReplying(undefined, 'prompt'));
      assert.equal(code, EXIT.ok);
      assert.deepEqual(printed, [replyText('prompt', { context: 'tests failed' })]);
    });

    it('keeps the text for the next prompt when the prompt hook refuses the prompt or fails', async () => {
      const harness = new CliHarness();
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'));
      const refused = await run(harness, PROMPT, hookReplying({ verdict: { kind: 'block', reason: 'a secret' } }, 'prompt'));
      assert.deepEqual(refused.printed, [replyText('prompt', { verdict: { kind: 'block', reason: 'a secret' } })]);
      await assert.rejects(run(harness, PROMPT, () => Promise.reject(new Error('disk full'))));
      const failing: CommandRun = () => Promise.resolve(EXIT.failed);
      assert.deepEqual((await run(harness, PROMPT, failing)).printed, []);
      const next = await run(harness, PROMPT, hookReplying(undefined, 'prompt'));
      assert.deepEqual(next.printed, [replyText('prompt', { context: 'tests failed' })]);
    });

    it('takes once in a prompt hook run inside another', async () => {
      const harness = new CliHarness();
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'));
      const nesting: CommandRun = (args, given) => runHook(hookReplying({ context: 'inner' }, 'prompt'), args, given, recorder().report);
      const { printed } = await run(harness, PROMPT, nesting);
      assert.deepEqual(printed, [replyText('prompt', { context: 'tests failed\n\ninner' })]);
    });

    it('keeps nothing on a host whose tool-end reply carries its own text', async () => {
      const harness = new CliHarness();
      const toolEnd = await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'), SHIPPED_HOST);
      assert.deepEqual(toolEnd.printed, [replyText('tool-end', { context: 'tests failed' })]);
      const { printed } = await run(harness, PROMPT, hookReplying(undefined, 'prompt'), SHIPPED_HOST);
      assert.deepEqual(printed, []);
    });

    it("removes a session's text no prompt took once a day old, at another session's prompt (T6331)", async () => {
      const harness = new CliHarness();
      await run(harness, TOOL_END, hookReplying({ context: 'tests failed' }, 'tool-end'));
      harness.clock.advance(CARRY_MAX_AGE_MS + 1);
      const other = JSON.stringify({ session_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
      assert.deepEqual((await run(harness, other, hookReplying(undefined, 'prompt'))).printed, []);
      const { printed } = await run(harness, PROMPT, hookReplying(undefined, 'prompt'));
      assert.deepEqual(printed, []);
    });

    it('runs the hook as it is when its input names no session', async () => {
      const harness = new CliHarness();
      await run(harness, '{"hook_event_name":"PostToolUse"}', hookReplying({ context: 'tests failed' }, 'tool-end'));
      const { printed } = await run(harness, PROMPT, hookReplying(undefined, 'prompt'));
      assert.deepEqual(printed, []);
    });
  });

  it('passes stderr through and takes only hook commands', async () => {
    const errors: string[] = [];
    const runtime = new CliHarness().runtime({}, { stdout: () => undefined, stderr: (line) => errors.push(line) });
    await runHook((_args, given) => {
      given.out.stderr('warn');
      return Promise.resolve(EXIT.ok);
    }, ARGS, runtime, recorder().report);
    assert.deepEqual(errors, ['warn']);
    assert.equal(isHookCommand('hook push-guard'), true);
    assert.equal(isHookCommand('hookup'), false);
    assert.equal(isHookCommand('inbox add'), false);
  });
});
