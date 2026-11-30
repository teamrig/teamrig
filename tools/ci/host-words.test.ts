import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Declarations } from '../../src/composition/loader.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { codeText, fileCounts, hitLine, hostHits, hostWords, isCoreFile } from './host-words.ts';

const WORDS = ['claude', 'codex'] as const;

describe('host-words', () => {
  it('reads the source files of src outside the host adapters and the fakes, never a spec', () => {
    assert.equal(isCoreFile('src/rules/places.ts'), true);
    assert.equal(isCoreFile('src/plugin-api/index.d.ts'), true);
    assert.equal(isCoreFile('src/rules/places.test.ts'), false);
    assert.equal(isCoreFile('src/adapters/hosts/claude-code/paths.ts'), false);
    assert.equal(isCoreFile('src/testing/fake-host.ts'), false);
    assert.equal(isCoreFile('src/adapters/connectors/github/index.ts'), true, 'a connector is no host: it may not name one');
    assert.equal(isCoreFile('tools/ci/host-words.ts'), false);
    assert.equal(isCoreFile('src/rules/notes.md'), false);
  });

  it("takes each host's product word from the declared names, one per host", async () => {
    assert.deepEqual(hostWords(await readDeclarations()), ['claude', 'codex', 'antigravity']);
  });

  it('stops on a host declaration the loader refused, which would read as a fall', () => {
    const declarations: Declarations = { hosts: [{ kind: 'refused', id: 'claude-code', notices: ['bad apiVersion'] }], connectors: [], terminals: [] };
    assert.throws(() => hostWords(declarations), /cannot read the name of claude-code \(bad apiVersion\)/);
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
      { path: 'src/a.ts', text: "export const isClaudeSessionId = (env: NodeJS.ProcessEnv) => env['CLAUDE_CODE_SESSION_ID'];\n// codex\nconst run = 'codex exec';" },
      { path: 'src/b.ts', text: '// only a comment naming Claude Code\nexport const x = 1;' },
      { path: 'src/adapters/hosts/codex-cli/a.ts', text: "const codex = 'codex';" },
      { path: 'src/a.test.ts', text: "const claude = 'claude';" },
    ];
    const hits = hostHits(files, WORDS);
    assert.deepEqual(hits.map(hitLine), ['src/a.ts:1: claude', 'src/a.ts:1: claude', 'src/a.ts:3: codex']);
    assert.deepEqual([...fileCounts(hits)], [['src/a.ts', 3]]);
  });

  it('lists the counts by path, only the files that name a host', () => {
    const counts = fileCounts([
      { path: 'src/z.ts', line: 1, word: 'claude' },
      { path: 'src/a.ts', line: 2, word: 'codex' },
      { path: 'src/z.ts', line: 3, word: 'claude' },
    ]);
    assert.deepEqual([...counts], [['src/a.ts', 1], ['src/z.ts', 2]]);
  });
});
