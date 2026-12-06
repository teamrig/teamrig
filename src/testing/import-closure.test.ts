import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { importClosure, loadedClosure } from './import-closure.ts';

describe('importClosure', () => {
  it('catches an outside import wherever it hides, the dynamic and re-exported ones too', () => {
    const root = resolve('/x');
    const files = new Map([
      [resolve(root, 'entry.ts'), "export { a } from './a.ts';\n// import 'node:comment';\n"],
      [resolve(root, 'a.ts'), "export * from 'node:fs';\nimport type { B } from './b.ts';\nexport const a = 'import \"node:string\"';\n"],
      [resolve(root, 'b.ts'), "import './a.ts';\nexport const b = await import('node:path');\nimport {\n  c,\n} from 'some-package';\n"],
    ]);
    const closure = importClosure(resolve(root, 'entry.ts'), root, (file) => files.get(file) ?? '');
    assert.deepEqual(closure.outside, ['a.ts imports node:fs', 'b.ts imports node:path', 'b.ts imports some-package']);
    assert.deepEqual(closure.files, ['a.ts', 'b.ts', 'entry.ts']);
  });
});

describe('loadedClosure (T6351)', () => {
  it('follows what a load evaluates: static imports and re-exports, never a type-only import or a dynamic one', () => {
    const root = resolve('/x');
    const files = new Map([
      [resolve(root, 'entry.ts'), "import { a } from './a.ts';\nimport type { T } from './typed.ts';\nexport type { U } from './typed-out.ts';\nexport * from './out.ts';\nconst lazy = () => import('./lazy.ts');\n// import './comment.ts';\n"],
      [resolve(root, 'a.ts'), "import { type B } from './b.ts';\nimport './side.ts';\nimport { readFileSync } from 'node:fs';\nexport const a = \"import './string.ts'\";\n"],
      [resolve(root, 'b.ts'), 'export type B = string;\n'],
      [resolve(root, 'side.ts'), ''],
      [resolve(root, 'out.ts'), "import { a } from './a.ts';\n"],
    ]);
    assert.deepEqual(loadedClosure(resolve(root, 'entry.ts'), root, (file) => files.get(file) ?? ''), ['a.ts', 'b.ts', 'entry.ts', 'out.ts', 'side.ts']);
  });
});
