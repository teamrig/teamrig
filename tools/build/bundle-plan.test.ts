import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { BUNDLE_ENTRIES, bundleProblems, type BundleOutputs, treeSpecifier, TREE_SCRIPTS, withTreeSpecifiers } from './bundle-plan.ts';

const DIST = 'plugins/teamrig/dist';
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

/** A metafile with one output per entry, each holding its entry and the given extra modules. */
function outputs(extra: Readonly<Record<string, readonly string[]>> = {}): Record<string, BundleOutputs[string]> {
  const found: Record<string, BundleOutputs[string]> = {};
  for (const entry of BUNDLE_ENTRIES) {
    const path = posix.join(DIST, entry);
    const inputs: Record<string, unknown> = { [path]: {} };
    for (const module of extra[entry] ?? []) inputs[posix.join(DIST, module)] = {};
    found[path] = { entryPoint: path, inputs };
  }
  return found;
}

/** Whether a module's code, not a string in it, reads `import.meta.url`. */
function readsOwnUrl(path: string): boolean {
  const text = readFileSync(path, 'utf8');
  if (!text.includes('import.meta')) return false;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) && node.name.text === 'url') found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('bundle plan', () => {
  describe('treeSpecifier', () => {
    it('names a tree script relative to the output that imports it', () => {
      assert.equal(treeSpecifier('cli/main.js', 'kit/launcher.js'), '../kit/launcher.js');
      assert.equal(treeSpecifier('kit/other.js', 'kit/launcher.js'), './launcher.js');
      assert.equal(treeSpecifier('main.js', 'install/install-teamrig.js'), './install/install-teamrig.js');
    });
  });

  describe('withTreeSpecifiers', () => {
    it('rewrites each tree placeholder, in either quote, from the output that holds it', () => {
      const text = 'import "teamrig-tree:kit/launcher.js";\nawait import(\'teamrig-tree:install/install-teamrig.js\');\n';
      assert.equal(
        withTreeSpecifiers(text, 'serve/hook-worker.js'),
        'import "../kit/launcher.js";\nawait import(\'../install/install-teamrig.js\');\n',
      );
    });

    it('leaves a text with no placeholder as it is', () => {
      assert.equal(withTreeSpecifiers('import "./x.js";\n', 'cli/main.js'), 'import "./x.js";\n');
    });

    it('refuses a placeholder that names no tree script', () => {
      assert.throws(
        () => withTreeSpecifiers('import "teamrig-tree:cli/other.js";\n', 'cli/main.js'),
        /cli\/main\.js imports cli\/other\.js from the tree, which is no tree script/,
      );
    });
  });

  describe('bundleProblems', () => {
    it('passes a bundle with one output per entry at its own path', () => {
      assert.deepEqual(bundleProblems(outputs({ 'cli/main.js': ['core/x.js'] }), DIST), []);
    });

    it('refuses a bundle missing an entry', () => {
      const built = outputs();
      delete built[posix.join(DIST, 'serve/hook-worker.js')];
      assert.deepEqual(bundleProblems(built, DIST), ['serve/hook-worker.js has no bundle of its own at its own path']);
    });

    it('refuses an entry built into another output, whose top-level code would run there', () => {
      assert.deepEqual(bundleProblems(outputs({ 'cli/guard-main.js': ['cli/main.js'] }), DIST), [
        `${DIST}/cli/guard-main.js holds the entry cli/main.js, whose top-level code would run there`,
      ]);
    });

    it('refuses a tree script inlined into an output, where it would run itself', () => {
      assert.deepEqual(bundleProblems(outputs({ 'cli/main.js': ['kit/launcher.js'] }), DIST), [
        `${DIST}/cli/main.js holds kit/launcher.js, which would run itself in every run of it`,
      ]);
    });
  });

  it('names as a tree script every module that is no entry and finds files from its own path', () => {
    // Inlined into a bundle, `import.meta.url` names the bundle, not the module: a module that reads it must be an
    // entry, which keeps its path, or a tree script, which the bundles import from the tsc tree.
    const modules = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .map((path) => relative(SRC, join(SRC, path)).split(sep).join(posix.sep))
      .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.startsWith('testing/'))
      .filter((path) => readsOwnUrl(join(SRC, path)))
      .map((path) => path.replace(/\.ts$/, '.js'))
      .filter((path) => !BUNDLE_ENTRIES.includes(path));
    assert.deepEqual(modules.sort(), [...TREE_SCRIPTS].sort());
  });
});
