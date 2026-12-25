import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  BUNDLE_ENTRIES,
  bundleProblems,
  type MetafileImport,
  type MetafileOutput,
  treeSpecifier,
  TREE_SCRIPTS,
  withTreeSpecifiers,
} from './bundle-plan.ts';

const DIST = 'plugins/teamrig/dist';
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const MAIN = posix.join(DIST, 'cli/main.js');

/** A metafile the spec can change: each module's imports, and each output. */
interface Metafile {
  readonly inputs: Record<string, { readonly imports: readonly MetafileImport[] }>;
  readonly outputs: Record<string, MetafileOutput>;
}

/** A metafile with one output per entry, each holding its entry and the given extra modules, none importing a thing. */
function metafile(extra: Readonly<Record<string, readonly string[]>> = {}): Metafile {
  const built: Metafile = { inputs: {}, outputs: {} };
  for (const entry of BUNDLE_ENTRIES) {
    const path = posix.join(DIST, entry);
    const inputs: Record<string, unknown> = { [path]: {} };
    built.inputs[path] = { imports: [] };
    for (const module of extra[entry] ?? []) inputs[posix.join(DIST, module)] = {};
    built.outputs[path] = { entryPoint: path, inputs, imports: [] };
  }
  return built;
}

/** A static import of a package or a Node.js module, as the metafile records one left outside the bundle. */
function external(path: string): MetafileImport {
  return { path, kind: 'import-statement', external: true };
}

/**
 * cli/main.js importing core/eager.js statically and core/lazy.js lazily; eager imports `yaml` and node:fs, lazy
 * imports `lazyPackage`; the output's top imports what is given.
 */
function lazyPackage(lazyPackage: string, top: readonly string[]): Metafile {
  const built = metafile({ 'cli/main.js': ['core/eager.js', 'core/lazy.js'] });
  built.inputs[MAIN] = {
    imports: [
      { path: posix.join(DIST, 'core/eager.js'), kind: 'import-statement' },
      { path: posix.join(DIST, 'core/lazy.js'), kind: 'dynamic-import' },
      { path: 'teamrig-tree:kit/kit-sigstore.js', kind: 'dynamic-import', external: true },
    ],
  };
  built.inputs[posix.join(DIST, 'core/eager.js')] = { imports: [external('yaml'), external('node:fs')] };
  built.inputs[posix.join(DIST, 'core/lazy.js')] = { imports: [external(lazyPackage)] };
  built.outputs[MAIN] = {
    entryPoint: MAIN,
    inputs: { [MAIN]: {} },
    imports: [...top.map(external), external('teamrig-tree:kit/launcher.js')],
  };
  return built;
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

    it('rewrites a tree module placeholder like a tree script one', () => {
      assert.equal(
        withTreeSpecifiers('await import("teamrig-tree:kit/kit-sigstore.js");\n', 'cli/main.js'),
        'await import("../kit/kit-sigstore.js");\n',
      );
    });

    it('leaves a text with no placeholder as it is', () => {
      assert.equal(withTreeSpecifiers('import "./x.js";\n', 'cli/main.js'), 'import "./x.js";\n');
    });

    it('refuses a placeholder that names no tree script', () => {
      assert.throws(
        () => withTreeSpecifiers('import "teamrig-tree:cli/other.js";\n', 'cli/main.js'),
        /cli\/main\.js imports cli\/other\.js from the tree, which is no tree script or module/,
      );
    });
  });

  describe('bundleProblems', () => {
    it('passes a bundle with one output per entry at its own path', () => {
      assert.deepEqual(bundleProblems(metafile({ 'cli/main.js': ['core/x.js'] }), DIST), []);
    });

    it('refuses a bundle missing an entry', () => {
      const built = metafile();
      delete built.outputs[posix.join(DIST, 'serve/hook-worker.js')];
      assert.deepEqual(bundleProblems(built, DIST), ['serve/hook-worker.js has no bundle of its own at its own path']);
    });

    it('refuses an entry built into another output, whose top-level code would run there', () => {
      assert.deepEqual(bundleProblems(metafile({ 'cli/guard-main.js': ['cli/main.js'] }), DIST), [
        `${DIST}/cli/guard-main.js holds the entry cli/main.js, whose top-level code would run there`,
      ]);
    });

    it('refuses a tree script inlined into an output, where it would run itself', () => {
      assert.deepEqual(bundleProblems(metafile({ 'cli/main.js': ['kit/launcher.js'] }), DIST), [
        `${DIST}/cli/main.js holds kit/launcher.js, which would run itself in every run of it`,
      ]);
    });

    it('refuses a tree module inlined into an output, where its packages would load in every run', () => {
      assert.deepEqual(bundleProblems(metafile({ 'serve/hook-worker.js': ['kit/kit-sigstore.js'] }), DIST), [
        `${DIST}/serve/hook-worker.js holds kit/kit-sigstore.js, whose packages would load in every run of it`,
      ]);
    });

    it('passes the packages at an output top that its entry reaches through static imports, Node.js and tree imports', () => {
      assert.deepEqual(bundleProblems(lazyPackage('@sigstore/verify', ['yaml', 'node:fs', 'fs']), DIST), []);
    });

    it('passes a package an entry reaches lazily when it also reaches it statically', () => {
      assert.deepEqual(bundleProblems(lazyPackage('yaml', ['yaml', 'node:fs']), DIST), []);
    });

    it('refuses a package at an output top that its entry reaches only through a lazy import', () => {
      assert.deepEqual(bundleProblems(lazyPackage('@sigstore/verify', ['yaml', 'node:fs', '@sigstore/verify']), DIST), [
        `${DIST}/cli/main.js loads @sigstore/verify at its top, which cli/main.js reaches only through a lazy import`,
      ]);
    });

    it('follows static imports however deep, and each module once through an import cycle', () => {
      const built = lazyPackage('@sigstore/verify', ['yaml', 'deep']);
      const deep = posix.join(DIST, 'core/deep.js');
      built.inputs[posix.join(DIST, 'core/eager.js')] = {
        imports: [external('yaml'), { path: deep, kind: 'import-statement' }],
      };
      built.inputs[deep] = { imports: [external('deep'), { path: posix.join(DIST, 'core/eager.js'), kind: 'import-statement' }] };
      assert.deepEqual(bundleProblems(built, DIST), []);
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
