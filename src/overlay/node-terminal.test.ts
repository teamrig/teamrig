import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { FALLBACK_SIZE, nodeHostTerminal, type TerminalInput, type TerminalOutput } from './node-terminal.ts';

/** Standard input a spec types into, keeping its raw modes, encoding and whether it flows. */
class Input extends EventEmitter implements TerminalInput {
  readonly rawModes: boolean[] = [];
  encoding: string | null = null;
  isFlowing = false;
  readonly isTTY: boolean;

  constructor(isTTY: boolean) {
    super();
    this.isTTY = isTTY;
  }

  setRawMode(isRaw: boolean): this {
    this.rawModes.push(isRaw);
    return this;
  }

  setEncoding(encoding: 'utf8'): this {
    this.encoding = encoding;
    return this;
  }

  resume(): this {
    this.isFlowing = true;
    return this;
  }

  pause(): this {
    this.isFlowing = false;
    return this;
  }
}

/** Standard output a spec resizes, keeping what was written. */
class Output extends EventEmitter implements TerminalOutput {
  readonly written: string[] = [];
  columns: number | undefined;
  rows: number | undefined;

  constructor(columns: number | undefined, rows: number | undefined) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  write(data: string): boolean {
    this.written.push(data);
    return true;
  }
}

describe('nodeHostTerminal', () => {
  it("reads its size from the output, else the fallback for a size the output does not give", () => {
    const output = new Output(132, 43);
    const terminal = nodeHostTerminal(new Input(true), output);
    assert.deepEqual(terminal.size(), { cols: 132, rows: 43 });
    output.columns = undefined;
    output.rows = 0;
    assert.deepEqual(terminal.size(), FALLBACK_SIZE);
    output.columns = 2.5;
    assert.deepEqual(terminal.size(), FALLBACK_SIZE);
  });

  it('hands what is typed to its listener as text until stopped, the input paused again after', () => {
    const input = new Input(true);
    const terminal = nodeHostTerminal(input, new Output(80, 24));
    const typed: string[] = [];
    const stop = terminal.onInput((data) => typed.push(data));
    assert.equal(input.encoding, 'utf8');
    assert.equal(input.isFlowing, true);
    input.emit('data', 'ls\r');
    stop();
    input.emit('data', 'late');
    assert.deepEqual(typed, ['ls\r']);
    assert.equal(input.isFlowing, false);
  });

  it('calls its resize listener on each resize until stopped', () => {
    const output = new Output(80, 24);
    const terminal = nodeHostTerminal(new Input(true), output);
    let calls = 0;
    const stop = terminal.onResize(() => {
      calls += 1;
    });
    output.emit('resize');
    stop();
    output.emit('resize');
    assert.equal(calls, 1);
  });

  it('writes to the output as given', () => {
    const output = new Output(80, 24);
    nodeHostTerminal(new Input(true), output).write('\u001b[Hhello');
    assert.deepEqual(output.written, ['\u001b[Hhello']);
  });

  it('sets raw mode only on an input that is a terminal', () => {
    const tty = new Input(true);
    nodeHostTerminal(tty, new Output(80, 24)).setRaw(true);
    const pipe = new Input(false);
    nodeHostTerminal(pipe, new Output(80, 24)).setRaw(true);
    assert.deepEqual(tty.rawModes, [true]);
    assert.deepEqual(pipe.rawModes, []);
  });
});
