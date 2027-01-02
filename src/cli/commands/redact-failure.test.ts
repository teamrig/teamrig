import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadShippedHosts } from '../../composition/host-ports.ts';
import type { HookEvent, ToolCall } from '../../ports/host/index.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { APP, CliHarness, TEAM } from '../../testing/cli-harness.ts';
import { hookEventOf } from '../../testing/host.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import type { CliRuntime } from '../runtime.ts';
import { errorClassOf, WITHHELD_NOTICE, withheldReplyOf } from './redact-failure.ts';

const shipped = await loadShippedHosts(hostDeps().run);

/** A run on a host whose bridge names no stand-in answer, so the notice goes back in its plain form. */
function runtimeWithNoStandIn(): CliRuntime {
  const host = shipped['codex-cli']?.ports;
  assert.ok(host !== undefined, 'codex-cli is not shipped');
  return { ...new CliHarness(TEAM).runtime(), host };
}

/** The end of a call in the team's project, with `answers` as what the host lets a hook do about its result. */
function endOf(answers: Pick<ToolCall, 'replaceable' | 'withheldOnBlock'>): HookEvent {
  return { ...hookEventOf({ cwd: APP, tool_name: 'Tool' }), call: { kind: 'other', name: 'Tool', input: {}, ...answers } };
}

/** Files no read of which answers, as on a disk that fails. */
class FailingFiles extends MemoryFiles {
  override async read(): Promise<never> {
    throw new Error('the disk failed');
  }
}

describe('errorClassOf (T7943)', () => {
  it('names an error by its class, and a thrown value that is no error by its type, never by what it says', () => {
    assert.equal(errorClassOf(new RangeError('a piece of the result')), 'RangeError');
    assert.equal(errorClassOf('a piece of the result'), 'string');
  });
});

describe('withheldReplyOf (T7943)', () => {
  it("gives the notice in the answer's own kind on a host that names no stand-in", async () => {
    const runtime = runtimeWithNoStandIn();
    assert.deepEqual(await withheldReplyOf(runtime, endOf({ replaceable: 'text' })), { toolOutput: WITHHELD_NOTICE });
    assert.deepEqual(await withheldReplyOf(runtime, endOf({ replaceable: ['text'] })), { toolOutput: [{ type: 'text', text: WITHHELD_NOTICE }] });
    assert.deepEqual(await withheldReplyOf(runtime, endOf({ replaceable: { stdout: 'text' } })), { toolOutput: { output: WITHHELD_NOTICE } });
  });

  it('has no reply for an event with no call, nor for a result the host neither replaces nor drops', async () => {
    const runtime = runtimeWithNoStandIn();
    assert.equal(await withheldReplyOf(runtime, { ...endOf({}), call: undefined }), undefined);
    assert.equal(await withheldReplyOf(runtime, endOf({})), undefined);
  });

  it('withholds the result when the read of the team itself fails', async () => {
    const runtime: CliRuntime = { ...runtimeWithNoStandIn(), files: new FailingFiles() };
    assert.deepEqual(await withheldReplyOf(runtime, endOf({ replaceable: 'text' })), { toolOutput: WITHHELD_NOTICE });
  });
});
