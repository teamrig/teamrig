import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./term-words-cli.ts', import.meta.url));
const total = (hits: number, files: number): string => `term-words: ${hits} wrong pairings in ${files} files; each part word keeps its one meaning (docs/glossary.md)\n`;

describe('term-words-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.run(CLI, [...args, '--root', repo.dir]);
  beforeEach(() => {
    repo = new TempRepo('term-words').init();
    repo.write('.gitignore', 'dist/\n');
    repo.write('README.md', 'Install the teamrig plugin; the Jira connector reads issues.\n');
    repo.write('src/a.ts', '/** The Codex CLI adapter runs it. */\nexport const x = 1;\n');
    repo.write('src/a.test.ts', "const planted = 'Jira adapter';\n");
    repo.write('dist/b.md', 'The Jira adapter.\n');
    repo.write('CHANGELOG.md', 'The GitHub plugin.\n');
  });
  afterEach(() => repo.remove());

  it('passes the right words, reading only the files a person reads in the repo', () => {
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(0, 2));
  });

  it('fails a wrong pairing in a file git holds or would add, naming the word to use', () => {
    repo.git('add', 'README.md');
    repo.git('commit', '-q', '-m', 'readme');
    repo.write('docs/new.md', 'one\nthe Codex connector runs it\n');
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `docs/new.md:2: "Codex connector": the word for it is adapter (docs/glossary.md)\n${total(1, 3)}`);
  });

  it('refuses an unknown option', () => {
    const result = check(['--list']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unknown option --list \(usage: term-words-cli\.ts \[--root <repo>\]\)/);
  });
});
