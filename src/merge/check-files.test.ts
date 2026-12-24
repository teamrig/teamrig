import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkOwnFiles, type ManifestText } from './check-files.ts';

/** Package files by `<before|after>:<path>`; a side not listed has no such file. */
function manifests(texts: Readonly<Record<string, unknown>> = {}): ManifestText {
  return (end, path) => {
    const text = texts[`${end}:${path}`];
    return text === undefined || typeof text === 'string' ? text : JSON.stringify(text);
  };
}

const NONE = manifests();

describe('checkOwnFiles: the files a check names', () => {
  it('counts the script and every changed file of its folder, and no other', () => {
    const changed = ['tools/review/main.ts', 'tools/review/lib/rules.ts', 'tools/other.ts', 'src/app.ts'];
    assert.deepEqual(checkOwnFiles(['node', 'tools/review/main.ts'], changed, NONE), ['tools/review/main.ts', 'tools/review/lib/rules.ts']);
  });

  it('counts a script at the repo root alone, named without its extension or by its folder too', () => {
    assert.deepEqual(checkOwnFiles(['node', 'review.js'], ['review.js', 'src/review.js', 'app.js'], NONE), ['review.js']);
    assert.deepEqual(checkOwnFiles(['node', './review'], ['review.ts', 'review/index.ts', 'review/other.ts', 'reviewer.ts'], NONE), ['review.ts', 'review/index.ts']);
  });

  it('counts a submodule or link the script lies under, and none beside it', () => {
    assert.deepEqual(checkOwnFiles(['node', 'tools/review/main.ts'], ['tools', 'tools/review', 'tool', 'tools/rev'], NONE), ['tools', 'tools/review']);
  });

  it('reads either separator and either letter case', () => {
    assert.deepEqual(checkOwnFiles(['node', '.\\Tools\\Review.ts'], ['tools/rules.ts'], NONE), ['tools/rules.ts']);
    assert.deepEqual(checkOwnFiles(['node', 'tools/review.ts'], ['Tools/Review.ts'], NONE), ['Tools/Review.ts']);
  });

  it('reads the file a flag loads and the files of a shell line', () => {
    assert.deepEqual(checkOwnFiles(['node', '--import=./hooks/load.mjs', 'review.js'], ['hooks/load.mjs'], NONE), ['hooks/load.mjs']);
    assert.deepEqual(checkOwnFiles(['sh', '-c', 'node "tools/review.ts" && true'], ['tools/review.ts'], NONE), ['tools/review.ts']);
  });

  it('skips a path outside the checkout and the package files the check is told to weigh', () => {
    const argv = ['node', '../shared/review.js', '/opt/review/run.js', 'C:/tools/run.js', 'package-lock.json', 'package.json'];
    const same = manifests({ 'before:package.json': {}, 'after:package.json': { dependencies: { a: '1.0.0' } } });
    assert.deepEqual(checkOwnFiles(argv, ['shared/review.js', 'opt/review/run.js', 'tools/run.js', 'package-lock.json', 'package.json'], same), []);
  });
});

describe('checkOwnFiles: a check that is a package script', () => {
  const scripts = { review: 'node tools/review.ts', prereview: 'npm run rules', rules: 'node rules/build.ts', build: 'tsc' };

  function change(after: unknown, before: unknown = { scripts }): ManifestText {
    return manifests({ 'before:package.json': before, 'after:package.json': after });
  }

  it('counts the files the script names, through its pre script and the scripts it runs', () => {
    const changed = ['tools/rules.ts', 'rules/build.ts', 'src/app.ts'];
    for (const argv of [['npm', 'run', 'review'], ['C:\\node\\npm.cmd', 'run', 'review'], ['node', '--run', 'review'], ['pnpm', 'review']]) {
      assert.deepEqual(checkOwnFiles(argv, changed, change({ scripts })), ['tools/rules.ts', 'rules/build.ts'], argv.join(' '));
    }
  });

  it('counts package.json when a script the check reaches changed, was added or was removed', () => {
    const { review, ...without } = scripts;
    for (const next of [{ ...scripts, review: 'true' }, { ...scripts, rules: 'true' }, { ...scripts, postreview: 'true' }, without]) {
      assert.deepEqual(checkOwnFiles(['npm', 'run', 'review'], ['package.json'], change({ scripts: next })), ['package.json'], `${review} -> ${JSON.stringify(next)}`);
    }
    assert.deepEqual(checkOwnFiles(['npm', 't'], ['package.json'], change({ scripts: { test: 'true' } }, { scripts: { test: 'node t.ts' } })), ['package.json']);
  });

  it('leaves package.json out for a dependency change and for a script the check does not reach', () => {
    assert.deepEqual(checkOwnFiles(['npm', 'run', 'review'], ['package.json'], change({ scripts, dependencies: { a: '2.0.0' } })), []);
    assert.deepEqual(checkOwnFiles(['npm', 'run', 'review'], ['package.json'], change({ scripts: { ...scripts, build: 'tsc -b' } })), []);
    assert.deepEqual(checkOwnFiles(['node', 'review.js'], ['package.json'], change({ scripts: { review: 'true' } })), [], 'a check that runs no package script');
  });

  it('counts package.json when its imports map changed or a side cannot be read', () => {
    assert.deepEqual(checkOwnFiles(['node', 'review.js'], ['package.json'], change({ scripts, imports: { '#rules': './x.js' } })), ['package.json']);
    assert.deepEqual(checkOwnFiles(['node', 'review.js'], ['package.json'], change('{')), ['package.json']);
    assert.deepEqual(checkOwnFiles(['node', 'review.js'], ['package.json'], NONE), ['package.json']);
  });
});
