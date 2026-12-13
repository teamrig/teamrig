import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_END, BLOCK_START, withBlock, withoutBlock, type BlockAdd, type RecordedBlock } from './hook-block.ts';
import type { HookLine } from './hook-lines.ts';

const MESSAGE: HookLine = { hook: 'commit-msg', command: 'secrets', sub: 'message', line: 'teamrig secrets message "$1" || exit 1' };
const STAMP: HookLine = { hook: 'commit-msg', command: 'stamp', sub: 'commit', line: 'teamrig stamp commit "$1" || true' };
const NOTE = '# teamrig install added these lines; teamrig kit uninstall takes them out.';

function changed(added: BlockAdd): Extract<BlockAdd, { kind: 'changed' }> {
  assert.equal(added.kind, 'changed');
  if (added.kind !== 'changed') throw new Error('unreachable');
  return added;
}

function recordOf(added: Extract<BlockAdd, { kind: 'changed' }>): RecordedBlock {
  return { digest: added.digest, created: added.created, newlineAdded: added.newlineAdded };
}

/** Adds the block, checks the text, then takes it out and checks the script is byte-equal to the one before. */
function roundTrip(script: string, lines: readonly HookLine[], expected: string): void {
  const added = changed(withBlock(script, lines));
  assert.equal(added.text, expected);
  assert.deepEqual(withoutBlock(added.text, recordOf(added)), { kind: 'removed', text: script });
}

describe('withBlock', () => {
  it('makes a new sh script holding the block where there is none, and uninstall removes the file', () => {
    const added = changed(withBlock(undefined, [MESSAGE, STAMP]));
    assert.equal(added.text, ['#!/bin/sh', BLOCK_START, NOTE, MESSAGE.line, STAMP.line, BLOCK_END, ''].join('\n'));
    assert.equal(added.created, true);
    assert.deepEqual(added.lines, [MESSAGE.line, STAMP.line]);
    assert.deepEqual(withoutBlock(added.text, recordOf(added)), { kind: 'removed', text: undefined });
  });

  it("puts the block before the script's first top-level exit or exec, its own lines kept", () => {
    roundTrip('#!/bin/sh\nnpm test\nexit 0\n', [MESSAGE], ['#!/bin/sh', 'npm test', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, 'exit 0', ''].join('\n'));
    roundTrip('#!/usr/bin/env bash\nexec node hook.js "$@"\n', [MESSAGE], ['#!/usr/bin/env bash', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, 'exec node hook.js "$@"', ''].join('\n'));
  });

  it('leaves an indented exit alone, as it ends only its own branch', () => {
    roundTrip('#!/bin/sh\nif false; then\n  exit 1\nfi\n', [MESSAGE], ['#!/bin/sh', 'if false; then', '  exit 1', 'fi', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, ''].join('\n'));
  });

  it("keeps the script's own line end and a missing last one", () => {
    roundTrip('#!/bin/sh\r\nnpm test\r\n', [MESSAGE], ['#!/bin/sh', 'npm test', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, ''].join('\r\n'));
    roundTrip('#!/bin/sh\nnpm test', [MESSAGE], ['#!/bin/sh', 'npm test', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, ''].join('\n'));
    roundTrip('#!/bin/sh\nexit 0', [MESSAGE], ['#!/bin/sh', BLOCK_START, NOTE, MESSAGE.line, BLOCK_END, 'exit 0'].join('\n'));
  });

  it('adds only the lines the script does not call yet, and nothing when it calls them all', () => {
    const script = '#!/bin/sh\nnode src/cli/main.ts secrets message "$1"\n';
    assert.deepEqual(changed(withBlock(script, [MESSAGE, STAMP])).lines, [STAMP.line]);
    roundTrip(script, [MESSAGE, STAMP], ['#!/bin/sh', 'node src/cli/main.ts secrets message "$1"', BLOCK_START, NOTE, STAMP.line, BLOCK_END, ''].join('\n'));
    assert.deepEqual(withBlock(`${script}teamrig stamp commit "$1"\n`, [MESSAGE, STAMP]), { kind: 'unchanged' });
  });

  it('leaves a script holding this very block, and replaces a block with other lines where it stands', () => {
    const once = changed(withBlock('#!/bin/sh\nexit 0\n', [MESSAGE]));
    assert.deepEqual(withBlock(once.text, [MESSAGE]), { kind: 'unchanged' });
    const twice = changed(withBlock(once.text, [MESSAGE, STAMP]));
    assert.equal(twice.text, ['#!/bin/sh', BLOCK_START, NOTE, MESSAGE.line, STAMP.line, BLOCK_END, 'exit 0', ''].join('\n'));
    assert.deepEqual(withoutBlock(twice.text, recordOf(twice)), { kind: 'removed', text: '#!/bin/sh\nexit 0\n' });
  });

  it('refuses a script sh would not run, or a block with no end', () => {
    const refused = [
      ['#!/usr/bin/env node\nconsole.log(1)\n', 'another program than sh'],
      ['#!/usr/bin/python3\n', 'another program than sh'],
      ['npm test\n', 'does not start with a #! line'],
      ['', 'does not start with a #! line'],
      ['#!/bin/sh\n\0\u0001', 'not a text file'],
      [`#!/bin/sh\n${BLOCK_START}\nnpm test\n`, `no ${BLOCK_END}`],
    ] as const;
    for (const [script, problem] of refused) {
      const added = withBlock(script, [MESSAGE]);
      assert.equal(added.kind, 'refused', script);
      if (added.kind === 'refused') assert.ok(added.problem.includes(problem), `${script}: ${added.problem}`);
    }
  });

  it('takes sh, bash and dash, directly or through env', () => {
    for (const shebang of ['#!/bin/sh', '#! /bin/sh -e', '#!/bin/bash', '#!/usr/bin/env sh', '#!/usr/bin/dash']) {
      assert.equal(withBlock(`${shebang}\n`, [MESSAGE]).kind, 'changed', shebang);
    }
  });
});

describe('withoutBlock', () => {
  const recorded = changed(withBlock('#!/bin/sh\nexit 0\n', [MESSAGE]));

  it('says absent for a script with no block', () => {
    assert.deepEqual(withoutBlock('#!/bin/sh\nexit 0\n', recordOf(recorded)), { kind: 'absent' });
  });

  it('leaves a block the person changed, or one with no end line', () => {
    assert.deepEqual(withoutBlock(recorded.text.replace(MESSAGE.line, 'teamrig secrets message "$1"'), recordOf(recorded)), { kind: 'edited' });
    assert.deepEqual(withoutBlock(`#!/bin/sh\n${BLOCK_START}\n`, recordOf(recorded)), { kind: 'edited' });
  });

  it('keeps a file install made once the person added lines of their own', () => {
    const made = changed(withBlock(undefined, [MESSAGE]));
    assert.deepEqual(withoutBlock(`${made.text}npm test\n`, recordOf(made)), { kind: 'removed', text: '#!/bin/sh\nnpm test\n' });
  });
});
