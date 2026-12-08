import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadClosure } from './load-closure.ts';

describe('loadClosure (T6807)', () => {
  it('follows value imports and re-exports, never a type-only or dynamic import, a comment or a string', () => {
    const root = resolve('/x');
    const files = new Map([
      [resolve(root, 'entry.ts'), "export { a } from './a.ts';\n// import './commented.ts';\nimport type { T } from './typed.ts';\n"],
      [resolve(root, 'a.ts'), "export * from './b.ts';\nexport type { U } from './typed-export.ts';\nexport const a = \"import './string.ts'\";\n"],
      [resolve(root, 'b.ts'), "import './side.ts';\nimport { type V } from './inline-type.ts';\nexport const b = () => import('./lazy.ts');\n"],
      [resolve(root, 'side.ts'), "import { a } from './a.ts';\nimport { x } from 'some-package';\n"],
    ]);
    assert.deepEqual(
      loadClosure(resolve(root, 'entry.ts'), root, (file) => files.get(file) ?? ''),
      ['a.ts', 'b.ts', 'entry.ts', 'inline-type.ts', 'side.ts'],
    );
  });
});
