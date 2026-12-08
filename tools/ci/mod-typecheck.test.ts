import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { builtFromUnder, formatDiagnostics, modDiagnostics, sourceOf } from './mod-typecheck.ts';

describe('sourceOf', () => {
  const dirs = { dist: 'C:/repo/plugins/teamrig/dist', source: 'C:/repo/src' };

  it('maps a built .js file under the dist to its .ts source', () => {
    assert.equal(sourceOf('C:/repo/plugins/teamrig/dist/mod/clear-hand.js', dirs), 'C:/repo/src/mod/clear-hand.ts');
  });

  it('reads backslashed paths and a dist given with a trailing slash', () => {
    assert.equal(sourceOf('C:\\repo\\plugins\\teamrig\\dist\\a.js', { dist: 'C:\\repo\\plugins\\teamrig\\dist\\', source: 'C:\\repo\\src' }), 'C:/repo/src/a.ts');
  });

  it('leaves a path outside the dist, or not a .js file, to TypeScript', () => {
    assert.equal(sourceOf('C:/repo/plugins/teamrig/types/index.js', dirs), undefined);
    assert.equal(sourceOf('C:/repo/plugins/teamrig/dist-old/a.js', dirs), undefined);
    assert.equal(sourceOf('C:/repo/plugins/teamrig/dist/a.json', dirs), undefined);
  });
});

describe('modDiagnostics', () => {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-mod-typecheck-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A checkout with a built `a.js` beside its typed source, and a mod hook importing the built file. */
  function checkout(name: string, hook: string): string {
    const dir = join(root, name);
    const files: Record<string, string> = {
      'tsconfig.mod.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2023',
          module: 'ESNext',
          moduleResolution: 'bundler',
          types: [],
          strict: true,
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ['plugin/hooks'],
      }),
      'plugin/dist/a.js': 'export const count = 1;\n',
      'src/a.ts': 'export const count: number = 1;\n',
      'plugin/hooks/register.ts': hook,
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  }

  function codes(dir: string): readonly number[] {
    return modDiagnostics(join(dir, 'tsconfig.mod.json'), builtFromUnder(dir, 'plugin/dist')).map((d) => d.code);
  }

  it('checks an import of built code against its source, though the built file exists', () => {
    const dir = checkout('typed', "import { count } from '../dist/a.js';\nexport const doubled: number = count * 2;\n");
    assert.deepEqual(codes(dir), []);
  });

  it('fails a hook that misuses a source type, which the untyped built file would hide (TS2322, not TS7016)', () => {
    const dir = checkout('misuse', "import { count } from '../dist/a.js';\nexport const label: string = count;\n");
    assert.deepEqual(codes(dir), [2322]);
  });

  it('leaves an import with no source to TypeScript, which reports it missing', () => {
    const dir = checkout('no-source', "import { gone } from '../dist/gone.js';\nexport const value = gone;\n");
    assert.deepEqual(codes(dir), [2307]);
  });

  it('returns the config error of a config that does not parse', () => {
    const dir = join(root, 'bad-config');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tsconfig.mod.json'), JSON.stringify({ compilerOptions: { moduleResolution: 'nowhere' } }));
    const diagnostics = modDiagnostics(join(dir, 'tsconfig.mod.json'), builtFromUnder(dir, 'plugin/dist'));
    assert.ok(diagnostics.length > 0);
    assert.match(formatDiagnostics(diagnostics, dir), /moduleResolution/);
  });
});
