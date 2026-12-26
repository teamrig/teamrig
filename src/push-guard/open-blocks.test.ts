import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenBlocks, type BlockReading } from './open-blocks.ts';
import { commandRun, unblocked } from './search-path.ts';
import { parseShell } from './tokenizer.ts';

/** What the blocks of a bash `line` with no subshell say of each command, one named `move` changing the folder. */
function readings(line: string): BlockReading[] {
  const blocks = new OpenBlocks();
  const { commands } = parseShell(line, 'bash');
  return commands.map((command, index) => {
    const unkeyed = unblocked(command.words);
    const reading = blocks.read(unkeyed, commandRun(commands, index));
    if (unkeyed.words[0]?.text === 'move') {
      blocks.moved();
    }
    return reading;
  });
}
const unsure = (line: string): boolean[] => readings(line).map((reading) => reading.unsure);
const undone = (line: string): boolean => readings(line).some((reading) => reading.undone);

describe('OpenBlocks', () => {
  it('takes the condition of an if as sure, its branches as unsure, and what follows the block as sure again', () => {
    assert.deepEqual(unsure('if a; then b; else c; fi; d'), [false, true, true, false, false]);
  });

  it('takes a loop and a case as unsure up to the keyword that ends them', () => {
    assert.deepEqual(unsure('while a; do b; done; c'), [true, true, false, false]);
    assert.deepEqual(unsure('case x in a) b;; fi|done) c;; esac; d').slice(-3), [true, false, false]);
  });

  it('takes a group as sure, unless it is the body of a function', () => {
    assert.deepEqual(unsure('{ a; b; }; c'), [false, false, false, false]);
    assert.deepEqual(unsure('f() { a; }; b'), [false, true, false, false]);
    assert.deepEqual(unsure('function f\n{ a; }; b'), [false, true, false, false]);
  });

  it('closes no block at a quoted keyword, nor at one that ends another kind', () => {
    assert.deepEqual(unsure("if a; then 'fi'; b; fi; c"), [false, true, true, false, false]);
    assert.deepEqual(unsure('if a; then b; done; c'), [false, true, true, true]);
  });

  it('undoes the folder change of a group that ran apart or may not have run', () => {
    for (const line of ['{ move; } | a', '{ move; } & a', 'a | { b; move; }', 'a && { move; }', '{ { move; }; } | a']) {
      assert.equal(undone(line), true, line);
    }
    for (const line of ['{ move; }; a', '{ a; } | b', 'a && { b; }', '{ move; } && a']) {
      assert.equal(undone(line), false, line);
    }
  });
});
