import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { parseSnapshot, type Snapshot } from './plugin-api-gate.ts';

const CLI = fileURLToPath(new URL('./plugin-api-surface-cli.ts', import.meta.url));
const SNAPSHOT = 'tools/ci/plugin-api-surface.json';
const WRITE = 'node tools/ci/plugin-api-surface-cli.ts --write';

/** The compiler options the reader takes from the repo's tsconfig.json; no `types`, as the temp repo has no packages. */
const TSCONFIG = JSON.stringify({
  compilerOptions: { target: 'ES2023', lib: ['ES2023'], module: 'NodeNext', moduleResolution: 'NodeNext', types: [], strict: true, allowImportingTsExtensions: true, noEmit: true },
  include: ['src'],
});

const port = (members: readonly string[]): string => ['export interface Tracker {', ...members.map((member) => `  ${member}`), '}', ''].join('\n');

describe('plugin-api-surface-cli', () => {
  let repo: TempRepo;
  const run = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  const version = (value: string): void => {
    repo.write('src/plugin-api/version.ts', `export const API_VERSION = '${value}';\n`);
  };
  const written = (): Snapshot => parseSnapshot(JSON.parse(readFileSync(join(repo.dir, SNAPSHOT), 'utf8')));

  beforeEach(() => {
    repo = new TempRepo('plugin-api-surface-cli');
    repo.write('tsconfig.json', TSCONFIG);
    version('2.0.0');
    repo.write('src/plugin-api/tracker.ts', port(['open(id: string): Promise<void>;', 'label?: string;']));
    repo.write('src/plugin-api/index.ts', "export { API_VERSION } from './version.ts';\nexport type { Tracker } from './tracker.ts';\n");
  });
  afterEach(() => repo.remove());

  it('fails with no snapshot, naming --write, which records the surface and its version', () => {
    const missing = run();
    assert.equal(missing.status, 1, missing.stderr);
    assert.equal(missing.stdout, `plugin API: no snapshot at ${SNAPSHOT}; record it: ${WRITE}\n`);

    const write = run(['--write']);
    assert.equal(write.status, 0, write.stderr);
    assert.equal(write.stdout, `plugin API: wrote ${SNAPSHOT} at 2.0.0\n`);
    assert.deepEqual(written(), {
      apiVersion: '2.0.0',
      surface: {
        API_VERSION: { optional: false, text: '"2.0.0"' },
        Tracker: { optional: false, text: 'interface' },
        'Tracker.label': { optional: true, text: 'string | undefined' },
        'Tracker.open': { optional: false, text: '(id: string) => Promise<void>' },
      },
    });

    const same = run();
    assert.equal(same.status, 0, same.stderr);
    assert.equal(same.stdout, `plugin API: 4 entries at 2.0.0 match ${SNAPSHOT}\n`);
  });

  it('fails an additive change until --write records it, with no version rise', () => {
    run(['--write']);
    repo.write('src/plugin-api/tracker.ts', port(['open(id: string): Promise<void>;', 'label?: string;', 'close?(id: string): Promise<void>;']));

    const behind = run();
    assert.equal(behind.status, 1, behind.stderr);
    assert.equal(behind.stdout, [`plugin API: the snapshot (${SNAPSHOT}, 2.0.0) is behind the surface at 2.0.0, 1 change(s):`, '  keeps added Tracker.close', `record it: ${WRITE}`, ''].join('\n'));
    assert.equal(run(['--write']).status, 0);
    assert.equal(run().status, 0);
  });

  it('fails a breaking change under the same major, and --write refuses to record it until the major rises', () => {
    run(['--write']);
    repo.write('src/plugin-api/tracker.ts', port(['open(id: string): Promise<void>;', 'label: string;']));

    const short = run();
    assert.equal(short.status, 1, short.stderr);
    assert.match(short.stdout, /^plugin API: 1 change\(s\) to the exported surface break an adapter, and API_VERSION \(src\/plugin-api\/version\.ts\) kept its major at 2\.0\.0 from 2\.0\.0:\n {2}breaks now-required Tracker\.label\n/u);
    const refused = run(['--write']);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stdout, /plugin API: wrote nothing: a change that breaks an adapter needs the major rise first\n$/u);
    assert.equal(written().surface['Tracker.label']?.optional, true);

    version('3.0.0');
    assert.equal(run().status, 1, 'the snapshot is still behind the major rise');
    const recorded = run(['--write']);
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.equal(written().apiVersion, '3.0.0');
    assert.equal(run().status, 0);
  });

  it('exits 2 on an unknown option, a broken snapshot or an entry with no API_VERSION', () => {
    const unknown = run(['--fix']);
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stderr, `plugin-api: unknown option --fix (${'usage: plugin-api-surface-cli.ts [--write] [--root <repo>]'})\n`);

    repo.write(SNAPSHOT, '{"apiVersion": "2.0.0", "surface": {"Tracker": {"text": 1}}}');
    const broken = run();
    assert.equal(broken.status, 2);
    assert.equal(broken.stderr, 'plugin-api: the snapshot entry Tracker needs a text string and an optional boolean\n');

    repo.write('src/plugin-api/index.ts', "export type { Tracker } from './tracker.ts';\n");
    const unversioned = run();
    assert.equal(unversioned.status, 2);
    assert.equal(unversioned.stderr, 'plugin-api: the plugin API exports no API_VERSION literal like "2.0.0" (it prints nothing)\n');
  });

  it('checks its own repo, which its snapshot holds, when no --root is given, and writes nothing in the cwd', () => {
    const own = repo.runOutside(CLI);
    assert.equal(own.stderr, '');
    assert.equal(own.status, 0, own.stdout);
    assert.deepEqual(own, repo.runOutside(CLI, ['--root', TOOLS_REPO]));
    assert.deepEqual(readdirSync(repo.outside), []);
  });
});
