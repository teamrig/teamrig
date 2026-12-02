import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HookEventName, HookReply } from '../ports/host/index.ts';
import { replyText } from '../testing/host.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { PromptCarry } from '../hooks/hook-carry.ts';
import { writeReply } from './hook-reply.ts';
import type { CliRuntime } from './runtime.ts';

/** One reply the runtime heard of, with how many stdout lines were out by then. */
interface Heard {
  readonly on: HookEventName;
  readonly reply: HookReply;
  readonly printed: number;
}

interface HookRun {
  readonly runtime: Pick<CliRuntime, 'out' | 'host' | 'env' | 'platform' | 'replied' | 'carried'>;
  /** What the hook printed, a line per entry. */
  readonly stdout: readonly string[];
  readonly heard: readonly Heard[];
}

/** A hook's run in the quiet world, on the shipped host; `listening` sets the runtime's `replied`. */
function hookRun(listening = true): HookRun {
  const world = quietWorld('dev', '');
  const stdout: string[] = [];
  const heard: Heard[] = [];
  const out = { stdout: (line: string): void => void stdout.push(line), stderr: (): void => undefined };
  const replied = (on: HookEventName, reply: HookReply): void => void heard.push({ on, reply, printed: stdout.length });
  const runtime = { out, host: world.host, env: {}, platform: world.platform };
  return { runtime: listening ? { ...runtime, replied } : runtime, stdout, heard };
}

describe('writeReply', () => {
  it('prints a reply once, worded as the host reads it', () => {
    const run = hookRun();
    const reply = { verdict: { kind: 'deny', reason: 'Why.' } } as const;
    writeReply(run.runtime, 'tool-start', reply);
    assert.deepEqual(run.stdout, [replyText('tool-start', reply)]);
    assert.notEqual(run.stdout[0], '');
  });

  it('prints nothing and tells nothing when the hook has nothing to say', () => {
    const run = hookRun();
    writeReply(run.runtime, 'tool-start', undefined);
    writeReply(run.runtime, 'tool-start', {});
    assert.deepEqual(run.stdout, []);
    assert.deepEqual(run.heard, []);
  });

  it('tells the runtime of a reply once its text is out', () => {
    const run = hookRun();
    const reply = { verdict: { kind: 'deny', reason: 'Why.' } } as const;
    writeReply(run.runtime, 'tool-start', reply);
    assert.deepEqual(run.heard, [{ on: 'tool-start', reply, printed: 1 }]);
  });

  it('gives the carried tool-end text before a prompt reply\'s own, once', () => {
    const run = hookRun();
    const carried = new PromptCarry({ context: 'Tool said.', notice: 'Tool note.' });
    const runtime = { ...run.runtime, carried };
    writeReply(runtime, 'prompt', { context: 'Prompt said.' });
    writeReply(runtime, 'prompt', { context: 'Again.' });
    assert.deepEqual(run.stdout, [
      replyText('prompt', { context: 'Tool said.\n\nPrompt said.', notice: 'Tool note.' }),
      replyText('prompt', { context: 'Again.' }),
    ]);
    assert.equal(carried.state, 'given');
  });

  it('gives the carried text alone when the prompt hook had nothing to say', () => {
    const run = hookRun();
    const carried = new PromptCarry({ context: 'Tool said.' });
    writeReply({ ...run.runtime, carried }, 'prompt', undefined);
    assert.deepEqual(run.stdout, [replyText('prompt', { context: 'Tool said.' })]);
    assert.equal(carried.state, 'given');
  });

  it('leaves the carried text out of a refused prompt, to be kept again', () => {
    const run = hookRun();
    const carried = new PromptCarry({ context: 'Tool said.' });
    const refusal = { verdict: { kind: 'deny', reason: 'No.' } } as const;
    writeReply({ ...run.runtime, carried }, 'prompt', refusal);
    assert.deepEqual(run.stdout, [replyText('prompt', refusal)]);
    assert.equal(carried.state, 'refused');
  });

  it('gives no carried text with a reply to another event', () => {
    const run = hookRun();
    const carried = new PromptCarry({ context: 'Tool said.' });
    writeReply({ ...run.runtime, carried }, 'tool-end', undefined);
    assert.deepEqual(run.stdout, []);
    assert.equal(carried.state, 'open');
  });

  it('prints a reply on a runtime with no listener', () => {
    const run = hookRun(false);
    writeReply(run.runtime, 'tool-start', { verdict: { kind: 'deny', reason: 'Why.' } });
    assert.equal(run.stdout.length, 1);
    assert.deepEqual(run.heard, []);
  });
});
