import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { BUNDLE_ENTRIES, bundleProblems, TREE_PREFIX, TREE_SCRIPTS, withTreeSpecifiers } from './bundle-plan.ts';
import { DIST_DIR } from './dist-dir.ts';

// Runs after tsc, before the vendor step and the integrity list (T8033): rebuilds each script run by path as one file,
// in place, from tsc's output. A dynamic import stays lazy inside the file, so what a run needs only sometimes never
// runs otherwise. Packages stay outside the bundle and load from dist/node_modules.
const dist = resolve(DIST_DIR);
const distPath = (path: string): string => relative(dist, path).split(sep).join(posix.sep);

/** Points each import of a tree script at a placeholder, so the bundle loads it from the tree, never inlines it. */
const treeScripts: Plugin = {
  name: 'teamrig-tree-scripts',
  setup(builder) {
    builder.onResolve({ filter: /^\.\.?\// }, (args) => {
      const path = distPath(resolve(args.resolveDir, args.path));
      return TREE_SCRIPTS.includes(path) ? { path: `${TREE_PREFIX}${path}`, external: true } : undefined;
    });
  },
};

const result = await build({
  entryPoints: BUNDLE_ENTRIES.map((entry) => posix.join(DIST_DIR, entry)),
  outdir: DIST_DIR,
  outbase: DIST_DIR,
  entryNames: '[dir]/[name]',
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  plugins: [treeScripts],
  metafile: true,
  write: false,
  logLevel: 'warning',
});
const problems = bundleProblems(result.metafile.outputs, DIST_DIR);
if (problems.length > 0) throw new Error(`the bundle cannot ship:\n${problems.join('\n')}`);
for (const file of result.outputFiles) {
  await mkdir(dirname(file.path), { recursive: true });
  await writeFile(file.path, withTreeSpecifiers(file.text, distPath(file.path)));
}
