import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, recordField } from '../core/guards.ts';
import type { CallRefusal } from '../hooks/call-refusal.ts';
import { refusal } from '../hooks/permission.ts';
import type { HookEventName, HookReply } from '../ports/host/index.ts';
import { replyText } from '../testing/host.ts';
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
