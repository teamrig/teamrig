import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./invisible-chars-cli.ts', import.meta.url));
/** Built from their code points: written raw, they would be hits in this spec. */
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const total = (hits: number, files: number): string => `invisible-chars: ${hits} raw invisible characters in ${files} text files; spell each as its escape, which a reader sees\n`;

describe('invisible-chars-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  beforeEach(() => {
    repo = new TempRepo('invisible-chars').init();
  });
  afterEach(() => repo.remove());

  it('passes a repo whose text files hold no invisible character', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('docs/a.md', '# Title\n');
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(0, 2));
  });

  it('fails on each hit in a tracked or a new file, sorted by path, and skips an ignored one', () => {
    repo.write('src/b.ts', `const b = '${ZERO_WIDTH_SPACE}';\n`);
    repo.write('docs/a.md', `x\n${BYTE_ORDER_MARK}y\n`);
    repo.write('.gitignore', 'dist/\n');
    repo.write('dist/built.js', ZERO_WIDTH_SPACE);
    repo.git('add', 'src/b.ts', '.gitignore');
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `docs/a.md:2:1: U+FEFF\nsrc/b.ts:1:12: U+200B\n${total(2, 3)}`);
  });

  it('passes over a binary file and a tracked file deleted on disk', () => {
    writeFileSync(repo.write('img/a.png', ''), Buffer.concat([Buffer.from([0x89, 0x50, 0x00]), Buffer.from(ZERO_WIDTH_SPACE)]));
    repo.write('gone.md', 'text\n');
    repo.git('add', '-A');
    rmSync(join(repo.dir, 'gone.md'));
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(0, 0));
  });

  it('exits 2 on an unknown option', () => {
    const result = check(['--fix']);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, 'invisible-chars: unknown option --fix (usage: invisible-chars-cli.ts [--root <repo>])\n');
  });

  it('checks its own repo when no --root is given, and writes nothing in the cwd', () => {
    const own = repo.runOutside(CLI);
    assert.equal(own.stderr, '');
    assert.equal(own.status, 0, own.stdout);
    assert.deepEqual(own, repo.runOutside(CLI, ['--root', TOOLS_REPO]));
    assert.deepEqual(readdirSync(repo.outside), []);
  });
});
