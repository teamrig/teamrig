import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { landedRun, patchIdOf, type WorkCommit, workChanges } from './work-commits.ts';

describe('patchIdOf: a diff hashed so a rebase keeps it and a change to its lines moves it (T5900)', () => {
  const diff = (index: string, hunk: string, line: string, heading = 'near'): Buffer =>
    Buffer.from(`diff --git a/a.ts b/a.ts\nindex ${index} 100644\n--- a/a.ts\n+++ b/a.ts\n@@ ${hunk} @@ ${heading}\n-old\n+${line}\n`);

  it('counts a byte outside UTF-8 as itself (T8325)', () => {
    const ending = (byte: number): Buffer => Buffer.concat([diff('1111111..2222222', '-3,1 +3,1', 'new'), Buffer.from([0x2b, byte, 0x0a])]);
    assert.notEqual(patchIdOf(ending(0xe8)), patchIdOf(ending(0xe9)));
  });

  it('drops the blob ids and the hunk positions', () => {
    assert.equal(patchIdOf(diff('1111111..2222222', '-3,1 +3,1', 'new')), patchIdOf(diff('3333333..4444444', '-9,1 +10,1', 'new')));
  });

  it('counts every other byte, whitespace too', () => {
    assert.notEqual(patchIdOf(diff('1111111..2222222', '-3,1 +3,1', 'new')), patchIdOf(diff('1111111..2222222', '-3,1 +3,1', ' new')));
  });

  // CR, U+2028 and U+2029: characters other than a newline that a multi-line pattern takes for the end of a line.
  for (const code of [0x0d, 0x2028, 0x2029]) {
    it(`ends a line at a newline only, so all of a line holding U+${code.toString(16).padStart(4, '0')} counts (T8323)`, () => {
      const inside = String.fromCharCode(code);
      const idOf = (line: string): string => patchIdOf(diff('1111111..2222222', '-3,1 +3,1', line));
      assert.notEqual(idOf(`x${inside}@@ one`), idOf(`x${inside}@@ two`));
      assert.notEqual(idOf(`x${inside}index one`), idOf(`x${inside}index two`));
    });

    it(`drops a hunk heading whole when it holds U+${code.toString(16).padStart(4, '0')} (T8323)`, () => {
      const inside = String.fromCharCode(code);
      const under = (heading: string): string => patchIdOf(diff('1111111..2222222', '-3,1 +3,1', 'new', heading));
      assert.equal(under(`one${inside}a`), under(`two${inside}b`));
    });
  }
});

describe('workChanges: how a head differs from the approved one, commit for commit (T2913)', () => {
  const commit = (sha: string, subject: string, patch: string, merge = false): WorkCommit => ({ sha, subject, merge, patch });
  const A = commit('aaaaaaaaaa', 'core: a', 'pa');
  const B = commit('bbbbbbbbbb', 'docs: b', 'pb');

  it('finds none when the patches match in order, whatever the shas', () => {
    assert.deepEqual(workChanges([A, B], [commit('a2', 'core: a', 'pa'), commit('b2', 'docs: b', 'pb')]), []);
    assert.deepEqual(workChanges([], []), []);
  });

  it('names a changed commit by its subject, a dropped and an added one', () => {
    assert.deepEqual(workChanges([A, B], [commit('a222222222', 'core: a', 'pa2'), B]), ['changed aaaaaaaaa "core: a", now a22222222']);
    assert.deepEqual(workChanges([A, B], [A]), ['dropped bbbbbbbbb "docs: b"']);
    assert.deepEqual(workChanges([A], [A, B]), ['added bbbbbbbbb "docs: b"']);
  });

  it('names a reorder and any merge commit on either side', () => {
    assert.deepEqual(workChanges([A, B], [B, A]), ['reordered, now bbbbbbbbb, aaaaaaaaa']);
    const merge = commit('mmmmmmmmmm', 'merge main', '', true);
    assert.deepEqual(workChanges([A], [A, merge]), ['merge commit mmmmmmmmm "merge main": rebase it away']);
    assert.deepEqual(workChanges([A, merge], [A]), ['merge commit mmmmmmmmm "merge main": rebase it away']);
  });
});

describe("landedRun: a stacked branch's leading commits main holds under other shas (T3343)", () => {
  const commit = (sha: string, patch: string, merge = false): WorkCommit => ({ sha, subject: sha, merge, patch });
  const P = commit('p', 'pp');
  const Q = commit('q', 'pq');
  const C = commit('c', 'pc');
  const main = [commit('p2', 'pp'), commit('q2', 'pq'), commit('m', 'pm')];

  it('is the leading run of commits whose patch main carries', () => {
    assert.deepEqual(landedRun([P, Q, C], main), [P, Q]);
    assert.deepEqual(landedRun([C, P], main), [], 'a landed commit after the own work stays the branch\'s own');
    assert.deepEqual(landedRun([P, commit('x', '', true), Q, C], main), [P], 'a merge commit ends the run');
  });

  it('is empty when every commit is landed, as no work of the branch is left to approve', () => {
    assert.deepEqual(landedRun([P, Q], main), []);
    assert.deepEqual(landedRun([], main), []);
  });

  it("never matches a main merge commit's empty patch", () => {
    assert.deepEqual(landedRun([commit('e', ''), C], [commit('mm', '', true)]), []);
  });
});
