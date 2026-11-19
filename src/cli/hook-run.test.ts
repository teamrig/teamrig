import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, recordField } from '../core/guards.ts';
import { refusalOutput } from '../hooks/permission.ts';
import type { Refusal } from '../hooks/refusal-of.ts';
import { CliHarness } from '../testing/cli-harness.ts';
import type { ParsedArgs } from './args.ts';
import { isHookCommand, REPORT_DEADLINE_MS, runHook, type CommandRun, type RefusalReporter } from './hook-run.ts';
import { EXIT, type CliRuntime } from './runtime.ts';

const ARGS: ParsedArgs = { command: 'hook push-guard', positionals: [], flags: new Map<string, string>(), switches: new Set<string>(), rest: [], help: false, common: new Map<string, string>() };

interface Reported {
  readonly input: string;
  readonly refusal: Refusal;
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
    report: (_runtime, input, refusal) => {
      reported.push({ input, refusal });
      return Promise.resolve();
    },
  };
}

/** A hook that reads its stdin and prints `output`. */
function hookPrinting(output: string): CommandRun {
  return async (_args, runtime) => {
    await runtime.readStdin();
    if (output !== '') {
      runtime.out.stdout(output);
    }
    return EXIT.ok;
  };
}

describe('runHook', () => {
  it('reports a refusal with the payload the hook read, reading stdin once', async () => {
    const { runtime, printed, reads } = runtimeOf('{"tool_name":"Bash"}');
    const { report, reported } = recorder();
    const code = await runHook(hookPrinting(refusalOutput('no')), ARGS, runtime, report);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(printed, [refusalOutput('no')]);
    assert.deepEqual(reported, [{ input: '{"tool_name":"Bash"}', refusal: { event: 'PreToolUse', reason: 'no' } }]);
    assert.equal(reads(), 1);
  });

  it('reports nothing when the hook passes or only adds context', async () => {
    for (const output of ['', '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"x"}}']) {
      const { runtime } = runtimeOf('{}');
      const { report, reported } = recorder();
      await runHook(hookPrinting(output), ARGS, runtime, report);
      assert.deepEqual(reported, [], output);
    }
  });

  it('reads stdin for the report when the hook never did', async () => {
    const { runtime, reads } = runtimeOf('{"a":1}');
    const { report, reported } = recorder();
    const silent: CommandRun = (_args, given) => {
      given.out.stdout(refusalOutput('no'));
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
      await hookPrinting(refusalOutput('no'))(args, given);
      return EXIT.refused;
    };
    assert.equal(await runHook(refusing, ARGS, runtime, failing), EXIT.refused);
    assert.deepEqual(printed, [refusalOutput('no')]);
  });

  it("returns the hook's answer and exit code at the deadline when the report never settles", async () => {
    const { runtime, printed } = runtimeOf('{}');
    let started = false;
    const hanging: RefusalReporter = () => {
      started = true;
      return new Promise<void>(() => undefined);
    };
    const refusing: CommandRun = async (args, given) => {
      await hookPrinting(refusalOutput('no'))(args, given);
      return EXIT.refused;
    };
    const began = Date.now();
    assert.equal(await runHook(refusing, ARGS, runtime, hanging, 50), EXIT.refused);
    assert.ok(Date.now() - began < 2_000, `took ${Date.now() - began} ms`);
    assert.equal(started, true);
    assert.deepEqual(printed, [refusalOutput('no')]);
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
