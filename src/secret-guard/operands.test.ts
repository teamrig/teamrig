import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { programsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { fileOperands, gitGrepOperands } from './operands.ts';

/** The words of the line's first program that may name a file it prints. */
function operands(line: string, dialect: ShellDialect = 'bash'): string[] {
  const [run] = programsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
  return run === undefined ? [] : fileOperands(run.name, run.args).map((word) => word.text);
}

describe('fileOperands', () => {
  it('leaves out the script or pattern a printer takes first, past the options and their values', () => {
    const rows: readonly (readonly [line: string, expected: readonly string[]])[] = [
      ["sed -n 's/x/y/p' a.txt", ['-n', 'a.txt']],
      ['grep -rn TOKEN src', ['-rn', 'src']],
      ['grep -A 3 x a.txt', ['-A', '3', 'a.txt']],
      ['grep -A3 x a.txt', ['-A3', 'a.txt']],
      ['grep --max-count 2 x a.txt', ['--max-count', '2', 'a.txt']],
      ['grep -- -x a.txt', ['--', 'a.txt']],
      ["rg -i -g '*.ts' pattern src", ['-i', '-g', '*.ts', 'src']],
      ['sed -i.bak s/a/b/ a.txt', ['-i.bak', 'a.txt']],
      ["awk -F: -v n=1 '{print $1}' a.txt", ['-F:', '-v', 'n=1', 'a.txt']],
      ["jq --arg k v -r '.a' a.json", ['--arg', 'k', 'v', '-r', 'a.json']],
      ['findstr /r x a.txt', ['/r', 'a.txt']],
      ['cat a.txt b.txt', ['a.txt', 'b.txt']],
    ];
    for (const [line, expected] of rows) {
      assert.deepEqual(operands(line), expected, line);
    }
  });

  it('keeps every operand when an option gives the script or pattern, wherever it stands, leaving out only its text (T2175)', () => {
    const rows: readonly (readonly [line: string, expected: readonly string[]])[] = [
      ['grep -e x a.txt', ['-e', 'a.txt']],
      ['grep x a.txt -e y', ['x', 'a.txt', '-e']],
      ['grep -ie x a.txt', ['-ie', 'a.txt']],
      ['grep -ex a.txt', ['a.txt']],
      ['grep --reg=x a.txt', ['a.txt']],
      ['grep --regexp x a.txt', ['--regexp', 'a.txt']],
      ['sed --expression=s/a/b/ a.txt', ['a.txt']],
      ["gawk -e '{print}' a.txt", ['-e', 'a.txt']],
      ["gawk --source '{print}' a.txt", ['--source', 'a.txt']],
      ['findstr /C:x a.txt', ['a.txt']],
    ];
    for (const [line, expected] of rows) {
      assert.deepEqual(operands(line), expected, line);
    }
  });

  it('keeps the file an option reads the script from, as a printer may print it', () => {
    for (const line of ['grep -f p.txt a.txt', 'rg -f p.txt a.txt', 'sed -f s.sed a.txt', 'awk -f p.awk a.txt', 'jq -f f.jq a.json']) {
      const [run] = programsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' });
      assert.deepEqual(operands(line), run?.args.map((word) => word.text), line);
    }
  });

  it("reads Select-String's pattern by position or by name, in any case", () => {
    assert.deepEqual(operands("Select-String '.*' a.txt", 'powershell'), ['a.txt']);
    assert.deepEqual(operands('sls x -Path a.txt', 'powershell'), ['-Path', 'a.txt']);
    assert.deepEqual(operands('Select-String -pattern x a.txt', 'powershell'), ['-pattern', 'a.txt']);
    assert.deepEqual(operands('Select-String -Pattern:x a.txt', 'powershell'), ['a.txt']);
  });

  it('names no file for a program that reads only stdin', () => {
    assert.deepEqual(operands("tr -d '.*'"), []);
  });
});

describe('gitGrepOperands', () => {
  /** The words after `git grep` on the line that may name a file it prints. */
  function gitGrep(line: string): string[] {
    const [run] = programsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' });
    return run === undefined ? [] : gitGrepOperands(run.args.slice(1)).map((word) => word.text);
  }

  it('leaves out the pattern, first or after -e, and keeps the revisions, paths and pattern files (T2175)', () => {
    const rows: readonly (readonly [line: string, expected: readonly string[]])[] = [
      ['git grep -nE "x\\s*\\.env" -- src', ['-nE', '--', 'src']],
      ['git grep -n x HEAD -- .env', ['-n', 'HEAD', '--', '.env']],
      ['git grep -A 2 -e x -e y src', ['-A', '2', '-e', '-e', 'src']],
      ['git grep -ex src', ['src']],
      ['git grep --max-depth 1 x src', ['--max-depth', '1', 'src']],
      ['git grep -Oless x src', ['-Oless', 'src']],
      ['git grep -f p.txt src', ['-f', 'p.txt', 'src']],
    ];
    for (const [line, expected] of rows) {
      assert.deepEqual(gitGrep(line), expected, line);
    }
  });
});
