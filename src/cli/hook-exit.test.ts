import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { endsOnceAnswered, exitOnceFlushed, isHookRun } from './hook-exit.ts';
import { EXIT, type ProcessExit } from './runtime.ts';

/** What a stand-in `process.exit` throws, so the spec sees the exit without ending its own process. */
class Exited extends Error {
  readonly code: ProcessExit;

  constructor(code: ProcessExit) {
    super(`exit ${code}`);
    this.code = code;
  }
}

/** A stream that takes `ms` to send each write out, recording what went out and when the exit came. */
function slowStream(ms: number, events: string[]): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      setTimeout(() => {
        // The flush's own empty write goes out too; only the lines count.
        if (chunk.length > 0) {
          events.push(`out:${chunk.toString('utf8')}`);
        }
        done();
      }, ms);
    },
  });
}

describe('isHookRun', () => {
  it('is a hook run only when the first word is hook', () => {
    assert.equal(isHookRun(['hook', 'prompt-refuse']), true);
    assert.equal(isHookRun(['list', 'hook']), false);
    assert.equal(isHookRun([]), false);
  });
});

describe('endsOnceAnswered', () => {
  it('holds for a hook and for teamrig run, whatever program follows, and for no other command', () => {
    assert.equal(endsOnceAnswered(['hook', 'stop']), true);
    assert.equal(endsOnceAnswered(['run', '--session', 'dev', '--', 'ai-cli']), true);
    assert.equal(endsOnceAnswered(['test', '--', 'run']), false);
    assert.equal(endsOnceAnswered([]), false);
  });
});

describe('exitOnceFlushed (T2971)', () => {
  it('exits with the hook code only after each stream sent out what was written before', async () => {
    const events: string[] = [];
    const stdout = slowStream(30, events);
    const stderr = slowStream(10, events);
    stdout.write('{"decision":"deny"}\n');
    stderr.write('note\n');
    const exit = (code: ProcessExit): never => {
      events.push(`exit:${code}`);
      throw new Exited(code);
    };
    await assert.rejects(exitOnceFlushed(EXIT.refused, [stdout, stderr], exit), (error: unknown) => error instanceof Exited && error.code === EXIT.refused);
    assert.deepEqual(events, ['out:note\n', 'out:{"decision":"deny"}\n', 'exit:2']);
  });

  it('still exits when a stream failed, as when its reader closed', async () => {
    const broken = new Writable({ write: (_chunk, _encoding, done) => done(new Error('EPIPE')) });
    broken.on('error', () => undefined);
    const codes: ProcessExit[] = [];
    const exit = (code: ProcessExit): never => {
      codes.push(code);
      throw new Exited(code);
    };
    await assert.rejects(exitOnceFlushed(EXIT.ok, [broken], exit), Exited);
    assert.deepEqual(codes, [EXIT.ok]);
  });
});
