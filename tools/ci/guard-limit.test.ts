import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText, parseClientManifest } from '../../src/exec/client-integrity.ts';
import type { RunRequest, RunResult } from './dist-smoke.ts';
import { GUARD_RUNNER, GUARD_WORKER, hungGuardFinding, SMOKE_GUARD_LIMIT_MS, stretchGuardLimit, type CopyFiles } from './guard-limit.ts';

const ROOT = 'plugin';
const RUNNER = 'const before = 1;\nexport const GUARD_LIMIT_MS = 12_000;\nconst after = 2;\n';
const WORKER = 'export const worker = 1;\n';
const MAIN_HASH = clientFileHash('main');

/** A plugin copy in memory, and the paths written to it. */
class MemoryCopy implements CopyFiles {
  readonly written: string[] = [];
  readonly #texts: Map<string, string>;

  constructor(texts: Readonly<Record<string, string>>) {
    this.#texts = new Map(Object.entries(texts).map(([path, text]) => [join(ROOT, path), text]));
  }

  readonly read = (path: string): string => {
    const text = this.#texts.get(path);
    if (text === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }
    return text;
  };

  readonly write = (path: string, text: string): void => {
    this.written.push(path);
    this.#texts.set(path, text);
  };

  textOf(path: string): string {
    return this.read(join(ROOT, path));
  }
}

/** A copy holding `runner`, whose list names the hash of `listed`. */
function copyOf(runner: string, listed: string = runner): MemoryCopy {
  const list = new Map([
    ['dist/cli/main.js', MAIN_HASH],
    [GUARD_RUNNER, clientFileHash(listed)],
  ]);
  return new MemoryCopy({ [GUARD_RUNNER]: runner, [GUARD_WORKER]: WORKER, [CLIENT_MANIFEST]: clientManifestText(list) });
}

describe('stretchGuardLimit', () => {
  it('changes the limit line alone, and lists the new hash beside the others', () => {
    const copy = copyOf(RUNNER);
    assert.equal(stretchGuardLimit(ROOT, copy), undefined);
    const stretched = copy.textOf(GUARD_RUNNER);
    assert.equal(stretched, RUNNER.replace('12_000', String(SMOKE_GUARD_LIMIT_MS)));
    assert.deepEqual(
      parseClientManifest(copy.textOf(CLIENT_MANIFEST)),
      new Map([
        [GUARD_RUNNER, clientFileHash(stretched)],
        ['dist/cli/main.js', MAIN_HASH],
      ]),
    );
  });

  it('names a build with no limit line or another limit, and writes nothing', () => {
    for (const [runner, got] of [
      ['const other = 1;\n', 'none'],
      [RUNNER.replace('12_000', '20_000'), '20_000'],
    ] as const) {
      const copy = copyOf(runner);
      assert.match(stretchGuardLimit(ROOT, copy) ?? '', new RegExp(`with 12000 ms, got ${got}; rebuild the dist$`));
      assert.deepEqual(copy.written, []);
    }
  });

  it('names a runner its list does not match, or a list it cannot read, and writes nothing', () => {
    const edited = copyOf(RUNNER, 'the runner as built');
    const unlisted = new MemoryCopy({ [GUARD_RUNNER]: RUNNER, [CLIENT_MANIFEST]: 'not a list' });
    for (const copy of [edited, unlisted]) {
      assert.equal(stretchGuardLimit(ROOT, copy), 'dist/integrity.json does not list dist/cli/guard-runner.js as built; rebuild the dist');
      assert.deepEqual(copy.written, []);
    }
  });
});

describe('hungGuardFinding', () => {
  const BLOCKED: RunResult = { status: 2, stdout: '', stderr: 'teamrig blocked this call: its push-guard guard gave no answer within 12 s' };

  it('runs a guard whose thread never loads, passes its block at the shipped limit, and puts the thread back', () => {
    const copy = copyOf(RUNNER);
    const asked: RunRequest[] = [];
    let during = '';
    const finding = hungGuardFinding(
      ROOT,
      'node',
      (request) => {
        asked.push(request);
        during = copy.textOf(GUARD_WORKER);
        return BLOCKED;
      },
      copy,
    );
    assert.equal(finding, undefined);
    assert.deepEqual(asked, [{ file: 'node', args: [join(ROOT, 'dist/cli/guard-main.js'), 'hook', 'push-guard'], input: '{}' }]);
    assert.match(during, /^setInterval\(/);
    assert.equal(copy.textOf(GUARD_WORKER), WORKER);
  });

  it('names a call let through, a run killed from outside, and a block for another cause or at another limit', () => {
    const results: readonly RunResult[] = [
      { status: 0, stdout: '', stderr: '' },
      { status: null, stdout: '', stderr: 'spawnSync node ETIMEDOUT' },
      { status: 2, stdout: '', stderr: 'its push-guard guard could not load (x)' },
      { status: 2, stdout: '', stderr: 'its push-guard guard gave no answer within 45 s' },
    ];
    for (const result of results) {
      const finding = hungGuardFinding(ROOT, 'node', () => result, copyOf(RUNNER));
      assert.equal(finding, `a guard that never answers: expected a block (exit 2) at 12 s, got exit ${result.status ?? 'none'}: ${result.stderr}`);
    }
  });

  it('puts the thread back when the run throws', () => {
    const copy = copyOf(RUNNER);
    const run = (): RunResult => {
      throw new Error('no node');
    };
    assert.throws(() => hungGuardFinding(ROOT, 'node', run, copy), /no node/);
    assert.equal(copy.textOf(GUARD_WORKER), WORKER);
  });
});
