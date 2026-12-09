import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { TempRepo } from '../lib/temp-repo.ts';
import { readSurface } from './plugin-api-surface.ts';

/** The compiler options the reader takes from the repo's tsconfig.json; no `types`, as the temp repo has no packages. */
const TSCONFIG = JSON.stringify({
  compilerOptions: { target: 'ES2023', lib: ['ES2023'], module: 'NodeNext', moduleResolution: 'NodeNext', types: [], strict: true, allowImportingTsExtensions: true, noEmit: true },
  include: ['src'],
});

describe('plugin API surface', () => {
  let repo: TempRepo;

  beforeEach(() => {
    repo = new TempRepo('plugin-api-surface');
    repo.write('tsconfig.json', TSCONFIG);
    // An ES module package, as teamrig is, so a qualified name prints with its resolution-mode.
    repo.write('package.json', '{ "type": "module" }\n');
    repo.write('src/plugin-api/version.ts', "export const API_VERSION = '2.0.0';\n");
    repo.write('src/core/issue.ts', 'export interface Issue {\n  readonly id: string;\n  readonly title?: string;\n}\n');
    repo.write('src/core/other.ts', 'export interface Issue {\n  readonly key: number;\n}\n');
    repo.write(
      'src/core/tracker.ts',
      [
        "import type { Issue } from './issue.ts';",
        "import type { Issue as OtherIssue } from './other.ts';",
        'export interface Tracker {',
        '  open(id: string): Promise<Issue>;',
        '  find(key: number): Promise<OtherIssue | undefined>;',
        '  label?: (name: string) => void;',
        '}',
        '',
      ].join('\n'),
    );
    repo.write(
      'src/plugin-api/index.ts',
      [
        "export type { Tracker } from '../core/tracker.ts';",
        "export { API_VERSION } from './version.ts';",
        "export type Kind = 'a' | 'b';",
        'interface Ladder {',
        '  readonly rungs: number;',
        '  climb(): Map<string, Kind>;',
        '}',
        'export function makeLadder(size: number): Ladder {',
        '  return { rungs: size, climb: () => new Map() };',
        '}',
        '',
      ].join('\n'),
    );
  });
  afterEach(() => repo.remove());

  it('reads each export and every member of each repo type they reach, a clashing name keyed by its file', () => {
    assert.deepEqual(readSurface(repo.dir), {
      API_VERSION: { optional: false, text: '"2.0.0"' },
      Issue: { optional: false, text: 'interface' },
      'Issue.id': { optional: false, text: 'string' },
      'Issue.title': { optional: true, text: 'string | undefined' },
      Kind: { optional: false, text: '"a" | "b"' },
      Ladder: { optional: false, text: 'interface' },
      'Ladder.climb': { optional: false, text: '() => Map<string, Kind>' },
      'Ladder.rungs': { optional: false, text: 'number' },
      Tracker: { optional: false, text: 'interface' },
      'Tracker.find': { optional: false, text: '(key: number) => Promise<other:Issue | undefined>' },
      'Tracker.label': { optional: true, text: '((name: string) => void) | undefined' },
      'Tracker.open': { optional: false, text: '(id: string) => Promise<Issue>' },
      makeLadder: { optional: false, text: '(size: number) => Ladder' },
      'other:Issue': { optional: false, text: 'interface' },
      'other:Issue.key': { optional: false, text: 'number' },
    });
  });

  it('shows a member made required as optional turned false, so the gate can tell it from a changed type', () => {
    repo.write('src/core/issue.ts', 'export interface Issue {\n  readonly id: string;\n  readonly title: string;\n}\n');

    assert.deepEqual(readSurface(repo.dir)['Issue.title'], { optional: false, text: 'string' });
  });

  it('refuses a repo whose tsconfig.json it cannot read', () => {
    repo.write('tsconfig.json', '{ "compilerOptions": ');

    assert.throws(() => readSurface(repo.dir), /^Error: cannot read .*tsconfig\.json: /u);
  });

  it('refuses an entry file the compiler cannot find', () => {
    assert.throws(() => readSurface(repo.dir, 'src/plugin-api/missing.ts'), /src\/plugin-api\/missing\.ts is no module the compiler can read/u);
  });

  it('refuses an entry that exports nothing', () => {
    repo.write('src/plugin-api/script.ts', 'const local = 1;\n');

    assert.throws(() => readSurface(repo.dir, 'src/plugin-api/script.ts'), /src\/plugin-api\/script\.ts exports nothing/u);
  });
});
