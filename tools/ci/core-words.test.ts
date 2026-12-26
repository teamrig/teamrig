import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TempRepo } from '../lib/temp-repo.ts';
import { codeText, coreCode, fileCounts, hitLine, isCoreFile, wordHits } from './core-words.ts';

const WORDS = ['claude', 'codex'] as const;
const OWN = ['src/adapters/hosts/', 'src/testing/', 'src/composition/adapters.ts'] as const;

describe('core-words', () => {
  it('reads the source files of src outside the folders and files the check owns, never a spec', () => {
    assert.equal(isCoreFile('src/rules/places.ts', OWN), true);
    assert.equal(isCoreFile('src/plugin-api/index.d.ts', OWN), true);
    assert.equal(isCoreFile('src/rules/places.test.ts', OWN), false);
    assert.equal(isCoreFile('src/adapters/hosts/claude-code/paths.ts', OWN), false);
    assert.equal(isCoreFile('src/testing/fake-host.ts', OWN), false);
    assert.equal(isCoreFile('src/composition/adapters.ts', OWN), false, 'an owned file is skipped like an owned folder');
    assert.equal(isCoreFile('src/composition/loader.ts', OWN), true);
    assert.equal(isCoreFile('tools/ci/host-words.ts', OWN), false);
    assert.equal(isCoreFile('src/rules/notes.md', OWN), false);
  });

  it('blanks line, block and doc comments, keeping each line where it was, and leaves strings and templates whole', () => {
    const text = [
      '/** Claude Code reads it. */',
      "const dir = '.claude'; // the claude folder",
      '/* codex',
      '   too */ const url = `https://x/${dir}//claude`;',
      "const slashes = 'a // claude';",
    ].join('\n');
    const code = codeText('src/x.ts', text);
    assert.equal(code.split('\n').length, 5);
    assert.equal(code.length, text.length);
    assert.doesNotMatch(code, /Claude Code|the claude folder|codex/);
    assert.match(code, /const dir = '\.claude';/);
    assert.match(code, /`https:\/\/x\/\$\{dir\}\/\/claude`/);
    assert.match(code, /'a \/\/ claude'/);
  });

  it('counts a word anywhere in an identifier, a string or a variable name, case-blind, one hit per match', () => {
    const files = [
      { path: 'src/a.ts', text: "export const isClaudeSessionId = (env: NodeJS.ProcessEnv) => env['CLAUDE_CODE_SESSION_ID'];\n\nconst run = 'codex exec';" },
      { path: 'src/b.ts', text: 'export const x = 1;' },
    ];
    const hits = wordHits(files, WORDS);
    assert.deepEqual(hits.map(hitLine), ['src/a.ts:1: claude', 'src/a.ts:1: claude', 'src/a.ts:3: codex']);
    assert.deepEqual([...fileCounts(hits)], [['src/a.ts', 3]]);
  });

  it('reads the core files of a repo by path, their comments blanked, and none of a repo with no src', () => {
    const repo = new TempRepo('core-words');
    try {
      assert.deepEqual(coreCode(repo.dir, OWN), []);
      repo.write('src/b.ts', "// codex\nconst run = 'codex exec';\n");
      repo.write('src/a.ts', 'export const x = 1;\n');
      repo.write('src/adapters/hosts/codex-cli/a.ts', "const codex = 'codex';\n");
      repo.write('src/a.test.ts', "const claude = 'claude';\n");
      assert.deepEqual(coreCode(repo.dir, OWN), [
        { path: 'src/a.ts', text: 'export const x = 1;\n' },
        { path: 'src/b.ts', text: "        \nconst run = 'codex exec';\n" },
      ]);
    } finally {
      repo.remove();
    }
  });

  it('matches a word holding a space or a hyphen as written, and escapes its regex characters', () => {
    const files = [{ path: 'src/a.ts', text: "const a = 'Windows Terminal tab';\nconst b = 'gnome-terminal';\nconst c = 'gnomeXterminal';" }];
    assert.deepEqual(wordHits(files, ['windows terminal', 'gnome-terminal', 'a.b']).map(hitLine), ['src/a.ts:1: windows terminal', 'src/a.ts:2: gnome-terminal']);
  });

  it('lists the counts by path, only the files with a hit', () => {
    const counts = fileCounts([
      { path: 'src/z.ts', line: 1, word: 'claude' },
      { path: 'src/a.ts', line: 2, word: 'codex' },
      { path: 'src/z.ts', line: 3, word: 'claude' },
    ]);
    assert.deepEqual([...counts], [['src/a.ts', 1], ['src/z.ts', 2]]);
  });
});
