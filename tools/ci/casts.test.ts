import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type CastHit, castHitLine, castHits, isTypeScriptPath } from './casts.ts';

const hitsOf = (text: string, path = 'src/a.ts'): readonly CastHit[] => castHits([{ path, text }]);
const linesOf = (text: string, path?: string): readonly string[] => hitsOf(text, path).map(castHitLine);

describe('casts', () => {
  it('flags an as cast, and each step of a double cast', () => {
    assert.deepEqual(linesOf('const a = b as Foo;\n'), ['src/a.ts:1:11: as cast']);
    assert.deepEqual(linesOf('const a = b as unknown as Foo;\n'), ['src/a.ts:1:11: as cast', 'src/a.ts:1:11: as cast']);
  });

  it('flags an angle-bracket cast', () => {
    assert.deepEqual(linesOf('const a = <Foo>b;\n'), ['src/a.ts:1:11: angle-bracket cast']);
  });

  it('flags a non-null assertion', () => {
    assert.deepEqual(linesOf('const a = b!.c;\n'), ['src/a.ts:1:11: non-null assertion']);
  });

  it('flags any as a type, wherever it stands', () => {
    assert.deepEqual(linesOf('let a: any;\nfunction f(x: Array<any>): void {}\n'), ['src/a.ts:1:8: any', 'src/a.ts:2:21: any']);
  });

  it('passes as const, <const>, satisfies and a type guard', () => {
    const text = [
      "const a = ['x'] as const;",
      "const b = <const>['y'];",
      'const c = { d: 1 } satisfies Record<string, number>;',
      "function isText(x: unknown): x is string { return typeof x === 'string'; }",
      "const e = 'any as Foo!';",
      '',
    ].join('\n');
    assert.deepEqual(hitsOf(text), []);
  });

  it('reads a tsx file as JSX, where <Foo> opens an element and not a cast', () => {
    assert.deepEqual(linesOf('const a = <Foo />;\nconst b = c as Bar;\n', 'src/a.tsx'), ['src/a.tsx:2:11: as cast']);
  });

  it('reads TypeScript files only, declarations included', () => {
    for (const path of ['a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.d.ts']) assert.equal(isTypeScriptPath(path), true, path);
    for (const path of ['a.js', 'a.md', 'a.ts.txt']) assert.equal(isTypeScriptPath(path), false, path);
    assert.deepEqual(castHits([{ path: 'a.js', text: 'const a = b!;\n' }]), []);
  });

  it('lists hits file by file in the order given', () => {
    const hits = castHits([
      { path: 'z.ts', text: 'let a: any;\n' },
      { path: 'a.ts', text: 'const b = c!;\n' },
    ]);
    assert.deepEqual(hits.map((hit) => hit.path), ['z.ts', 'a.ts']);
  });
});
