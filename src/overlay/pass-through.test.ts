import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeHostTerminal, FakePtyStarter } from '../testing/fake-pty.ts';
import { passThrough, type PassThroughRun } from './pass-through.ts';

const RUN: PassThroughRun = { program: 'ai-cli', args: ['--resume', 'a b'], cwd: 'work', env: { TEAMRIG_SESSION: 's1' } };

/** Lets the pass-through reach its wait on the child's end. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('passThrough', () => {
  it('starts the program as asked, at the terminal size, with its environment as given', async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal({ cols: 120, rows: 40 });
    const running = passThrough(starter, terminal, RUN);
    await settle();
    assert.deepEqual(starter.last().request, { ...RUN, size: { cols: 120, rows: 40 } });
    starter.last().end({ kind: 'exited', code: 0 });
    await running;
  });

  it('passes what the program draws to the terminal and what the person types to the program, unchanged', async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal();
    const running = passThrough(starter, terminal, RUN);
    await settle();
    const child = starter.last();
    child.draw('\u001b[2J\u001b[Hready> ');
    terminal.type('hi\r');
    terminal.type('\u0007\u0003');
    assert.deepEqual(terminal.drawn, ['\u001b[2J\u001b[Hready> ']);
    assert.deepEqual(child.written, ['hi\r', '\u0007\u0003']);
    child.end({ kind: 'exited', code: 0 });
    await running;
  });

  it('passes each resize of the terminal on as its new size', async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal();
    const running = passThrough(starter, terminal, RUN);
    await settle();
    terminal.resizeTo({ cols: 100, rows: 30 });
    terminal.resizeTo({ cols: 60, rows: 20 });
    assert.deepEqual(starter.last().resized, [
      { cols: 100, rows: 30 },
      { cols: 60, rows: 20 },
    ]);
    starter.last().end({ kind: 'exited', code: 0 });
    await running;
  });

  it("answers the program's end, the terminal raw only for the run and followed no more", async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal();
    const running = passThrough(starter, terminal, RUN);
    await settle();
    assert.deepEqual(terminal.rawModes, [true]);
    starter.last().end({ kind: 'exited', code: 3 });
    assert.deepEqual(await running, { kind: 'exited', code: 3 });
    assert.deepEqual(terminal.rawModes, [true, false]);
    assert.equal(terminal.listening, 0);
    terminal.type('late');
    assert.deepEqual(starter.last().written, []);
  });

  it('answers a program stopped by a signal as stopped', async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal();
    const running = passThrough(starter, terminal, RUN);
    await settle();
    starter.last().kill();
    assert.deepEqual(await running, { kind: 'signal', signal: 'SIGHUP' });
    assert.equal(starter.last().isKilled, true);
  });

  it('throws as the starter does when the program cannot start, the terminal left as it was', async () => {
    const starter = new FakePtyStarter();
    starter.failure = new Error('ai-cli: not found');
    const terminal = new FakeHostTerminal();
    await assert.rejects(passThrough(starter, terminal, RUN), /ai-cli: not found/);
    assert.deepEqual(terminal.rawModes, []);
    assert.equal(terminal.listening, 0);
  });
});
