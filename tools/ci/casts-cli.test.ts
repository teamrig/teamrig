import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./casts-cli.ts', import.meta.url));
const total = (hits: number, files: number): string =>
  `casts: ${hits} casts, non-null assertions or any in ${files} TypeScript files; narrow with a type guard (as const and satisfies pass)\n`;

describe('casts-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  beforeEach(() => {
    repo = new TempRepo('casts').init();
  });
  afterEach(() => repo.remove());

  it('passes a repo whose TypeScript holds no cast, and reads no other file', () => {
    repo.write('src/a.ts', "export const a = ['x'] as const;\n");
    repo.write('src/b.js', 'const b = c;\n');
    repo.write('docs/a.md', 'x as Foo\n');
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(0, 1));
  });

  it('fails on each hit in a tracked or a new file, sorted by path, and skips an ignored one', () => {
    repo.write('src/b.ts', 'const b = c!;\n');
    repo.write('src/a.tsx', 'let a: any;\n');
    repo.write('.gitignore', 'dist/\n');
    repo.write('dist/built.d.ts', 'let d: any;\n');
    repo.git('add', 'src/b.ts', '.gitignore');
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `src/a.tsx:1:8: any\nsrc/b.ts:1:11: non-null assertion\n${total(2, 2)}`);
  });

  it('passes over a tracked file deleted on disk', () => {
    repo.write('src/gone.ts', 'const g = h as Foo;\n');
    repo.git('add', '-A');
    rmSync(join(repo.dir, 'src/gone.ts'));
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(0, 0));
  });

  it('exits 2 on an unknown option', () => {
    const result = check(['--fix']);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, 'casts: unknown option --fix (usage: casts-cli.ts [--root <repo>])\n');
  });

  it('checks its own repo when no --root is given, and writes nothing in the cwd', () => {
    const own = repo.runOutside(CLI);
    assert.equal(own.stderr, '');
    assert.equal(own.status, 0, own.stdout);
    assert.deepEqual(own, repo.runOutside(CLI, ['--root', TOOLS_REPO]));
    assert.deepEqual(readdirSync(repo.outside), []);
  });
});
