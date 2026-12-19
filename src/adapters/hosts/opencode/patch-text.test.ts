import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readApplyPatch } from './patch-text.ts';
import type { PatchOperation } from './patch-text.ts';

const BEGIN = '*** Begin Patch';
const END = '*** End Patch';

function patchOf(...lines: readonly string[]): string {
  return [BEGIN, ...lines, END].join('\n');
}

function assertReads(patch: string, operations: readonly PatchOperation[]): void {
  assert.deepEqual(readApplyPatch(patch), { ok: true, operations });
}

function assertRefuses(patch: string): void {
  const reading = readApplyPatch(patch);
  assert.equal(reading.ok, false, JSON.stringify(reading));
}

const UPDATE: readonly PatchOperation[] = [{ kind: 'update', path: 'file.py', addedLines: ['new'], removedLines: ['old'] }];

describe('readApplyPatch with OpenCode 2.5.1 grammar, markers and trimming', () => {
  it('trims the whole text like JavaScript, U+FEFF too and U+0085 not', () => {
    assertReads(`\ufeff${BEGIN}\n${END}\ufeff`, []);
    assertRefuses(`\u0085${BEGIN}\n${END}`);
    assertRefuses(`${BEGIN}\n${END}\u0085`);
  });

  it('requires the begin marker first and the end marker last and before no earlier end marker', () => {
    assertRefuses('bad');
    assertReads(patchOf('*** Update File: file.py', '@@', '-old', '+new'), UPDATE);
    assertRefuses(`${BEGIN}\n*** Update File: file.py\n@@\n-old\n+new`);
    assertRefuses(patchOf('*** Update File: file.py', '@@', '-old', '+new', END));
  });

  it('trims the path on both sides with JavaScript trim: U+FEFF goes, U+0085 stays', () => {
    assertReads(patchOf('*** Add File:  padded.txt  '), [{ kind: 'add', path: 'padded.txt', addedLines: [] }]);
    assertReads(patchOf('*** Add File: a.txt\ufeff'), [{ kind: 'add', path: 'a.txt', addedLines: [] }]);
    assertReads(patchOf('*** Delete File: b.txt\u0085'), [{ kind: 'delete', path: 'b.txt\u0085' }]);
    assertReads(patchOf('*** Update File:  a.txt\ufeff ', '*** Move to:  b.txt\ufeff ', '@@', '-old', '+new'), [
      { kind: 'update', path: 'a.txt', moveTo: 'b.txt', addedLines: ['new'], removedLines: ['old'] },
    ]);
    assertReads(patchOf('*** Update File: a.txt\u0085', '*** Move to: b.txt\u0085', '@@', '-old', '+new'), [
      { kind: 'update', path: 'a.txt\u0085', moveTo: 'b.txt\u0085', addedLines: ['new'], removedLines: ['old'] },
    ]);
  });

  it('strips a word heredoc delimiter with or without cat and its matching quotes', () => {
    for (const opener of ['<<EOF', "<<'EOF'", '<<"EOF"', 'cat <<DONE', "cat <<'WORD'", 'cat <<"WORD"']) {
      const word = opener.includes('DONE') ? 'DONE' : opener.includes('WORD') ? 'WORD' : 'EOF';
      assertReads(`${opener}\n${patchOf('*** Update File: file.py', '@@', '-old', '+new')}\n${word}\n`, UPDATE);
    }
    assertRefuses(`<"EOF'\n${patchOf('*** Update File: file.py', '@@', '-old', '+new')}\nEOF\n`);
  });
});

describe('readApplyPatch with OpenCode 2.5.1 grammar, hunks', () => {
  it('reads an add, a delete and an update with a move in order', () => {
    assertReads(
      patchOf(
        '*** Add File: path/add.py',
        '+abc',
        '+def',
        '*** Delete File: path/delete.py',
        '*** Update File: path/update.py',
        '*** Move to: path/update2.py',
        '@@ def f():',
        '-    pass',
        '+    return 123',
      ),
      [
        { kind: 'add', path: 'path/add.py', addedLines: ['abc', 'def'] },
        { kind: 'delete', path: 'path/delete.py' },
        { kind: 'update', path: 'path/update.py', moveTo: 'path/update2.py', addedLines: ['    return 123'], removedLines: ['    pass'] },
      ],
    );
  });

  it('reads the environment id only as the first line after begin and refuses an empty one there', () => {
    const reading = readApplyPatch(patchOf('*** Environment ID:  remote\u0085 ', '*** Add File: hello.txt', '+hello'));
    assert.deepEqual(reading, {
      ok: true,
      operations: [{ kind: 'add', path: 'hello.txt', addedLines: ['hello'] }],
      environmentId: 'remote\u0085',
    });
    assertRefuses(patchOf('*** Environment ID:   ', '*** Add File: hello.txt', '+hello'));
    assertRefuses(patchOf('', '*** Environment ID: remote', '*** Add File: hello.txt', '+hello'));
    assertRefuses(patchOf('*** Add File: a.txt', '+x', '*** Environment ID: late'));
  });

  it('reads a move only right after the update header, after any end-of-file line, and refuses an empty move', () => {
    assertReads(patchOf('*** Update File: a.txt', '*** End of File', '*** Move to: b.txt', '@@', '-old', '+new'), [
      { kind: 'update', path: 'a.txt', moveTo: 'b.txt', addedLines: ['new'], removedLines: ['old'] },
    ]);
    assertRefuses(patchOf('*** Update File: a.txt', '*** Move to:', '@@', '-old', '+new'));
    assertRefuses(patchOf('*** Update File: a.txt', '@@', '-old', '+new', '*** Move to: b.txt'));
  });

  it('refuses body lines after a delete and lines that are not plus lines after an add', () => {
    assertRefuses(patchOf('*** Delete File: a.txt', 'body'));
    assertRefuses(patchOf('*** Add File: a.txt', 'not plus'));
  });

  it('reads update chunks, bare empty context lines and end of file', () => {
    assertReads(
      patchOf('*** Update File: src/config.rs', '@@ impl Config', '-a', '+b', ' kept', '@@ fn other()', '-c', '+d', '+'),
      [{ kind: 'update', path: 'src/config.rs', addedLines: ['b', 'd', ''], removedLines: ['a', 'c'] }],
    );
    assertReads(patchOf('*** Update File: file.txt', '@@', ' context before', '', ' context after'), [
      { kind: 'update', path: 'file.txt', addedLines: [], removedLines: [] },
    ]);
    assertReads(patchOf('*** Update File: file.txt', '@@', '+quux', '*** End of File', ''), [
      { kind: 'update', path: 'file.txt', addedLines: ['quux'], removedLines: [] },
    ]);
  });

  it('refuses an empty update, an empty chunk and misplaced markers', () => {
    assertRefuses(patchOf('*** Update File: test.py'));
    assertRefuses(patchOf('*** Update File: file.txt', '@@'));
    assertRefuses(patchOf('*** Update File: file.txt', '@@', '@@', '+a'));
    assertRefuses(patchOf('*** Update File: file.txt', '@@', 'bad'));
    assertRefuses(patchOf('*** Update File: file.txt', '@@', '-old', '*** Move to: b.txt'));
  });

  it('strips one carriage return from each line and keeps any more', () => {
    assertReads(`${BEGIN}\r\n*** Update File: file.txt\r\n@@\r\n-old\r\n+new\r\n${END}\r\n`, [
      { kind: 'update', path: 'file.txt', addedLines: ['new'], removedLines: ['old'] },
    ]);
    assertReads(`${BEGIN}\r\n*** Update File: file.txt\r\n@@\r\n-old\r\r\n+new\r\r\r\n${END}\r\n`, [
      { kind: 'update', path: 'file.txt', addedLines: ['new\r\r'], removedLines: ['old\r'] },
    ]);
  });
});
