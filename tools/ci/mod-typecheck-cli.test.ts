import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('./mod-typecheck-cli.ts', import.meta.url));

describe('mod-typecheck cli', () => {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-mod-typecheck-cli-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A checkout whose mod hook assigns the built `count` to a `type`, with the dist already built. */
  function checkout(name: string, type: string): string {
    const dir = join(root, name);
    const files: Record<string, string> = {
      'tsconfig.mod.json': JSON.stringify({
        compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', types: [], strict: true, noEmit: true },
        include: ['plugins/teamrig/hooks'],
      }),
      'plugins/teamrig/dist/a.js': 'export const count = 1;\n',
      'src/a.ts': 'export const count: number = 1;\n',
      'plugins/teamrig/hooks/register.ts': `import { count } from '../dist/a.js';\nexport const value: ${type} = count;\n`,
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  }

  it('passes a mod that uses the source types as they are', () => {
    const result = spawnSync(process.execPath, [CLI], { cwd: checkout('pass', 'number'), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });

  it('fails a mod that misuses a source type, naming the hook file and the error', () => {
    const result = spawnSync(process.execPath, [CLI], { cwd: checkout('fail', 'string'), encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /plugins\/teamrig\/hooks\/register\.ts\(2,14\): error TS2322/);
  });
});
