import { posix } from 'node:path';

// What the bundle step (bundle.ts) builds and what it refuses (T8033). Each script a hook, a worker thread or the
// status line runs by its path is rebuilt in place as one file holding all it may import, so a hook run opens one file
// per entry, not the hundreds of the tsc tree (with esbuild's splitting, one chunk per set of lazy importers made it
// about 200). A lazy import stays lazy inside the file: its module runs only when the import does. tsc's tree stays
// beside the bundles: the mod imports dist/mod/*.js, the kit launcher's integrity list covers every file, and the tree
// scripts below run from it.

/** The scripts run by path, relative to the dist: each is bundled in place, so hooks.json and the launchers keep them. */
export const BUNDLE_ENTRIES: readonly string[] = [
  'cli/main.js',
  'cli/guard-main.js',
  'cli/guard-worker.js',
  'serve/hook-worker.js',
  'statusline/entry-main.js',
];

/**
 * Modules that run themselves when `process.argv[1]` is their own file (the kit launcher, the install script). Inlined
 * into an entry, `import.meta.url` would name the entry, so they would run on every hook run. A bundle imports them
 * from the tsc tree instead; each imports Node.js alone, so loading it from there duplicates no module.
 */
export const TREE_SCRIPTS: readonly string[] = ['kit/launcher.js', 'install/install-teamrig.js'];

/** The specifier a bundle carries for a tree script until its folder is known: each output names it from itself. */
export const TREE_PREFIX = 'teamrig-tree:';

/** The specifier an output at `output` imports tree script `script` with, both relative to the dist. */
export function treeSpecifier(output: string, script: string): string {
  const path = posix.relative(posix.dirname(output), script);
  return path.startsWith('.') ? path : `./${path}`;
}

/** An output's text, each tree placeholder replaced by the specifier from that output; throws on a non-tree script. */
export function withTreeSpecifiers(text: string, output: string): string {
  return text.replace(/(["'])teamrig-tree:([^"']+)\1/g, (_whole, quote: string, script: string) => {
    if (!TREE_SCRIPTS.includes(script)) {
      throw new Error(`${output} imports ${script} from the tree, which is no tree script`);
    }
    return `${quote}${treeSpecifier(output, script)}${quote}`;
  });
}

/** The part of esbuild's metafile the check reads: each output, the entry it was built for, and the modules in it. */
export interface BundleOutputs {
  readonly [output: string]: { readonly entryPoint?: string; readonly inputs: Readonly<Record<string, unknown>> };
}

/**
 * Why a bundle cannot ship, or none. `dist` is the dist folder as the metafile's paths start with it. Every entry has
 * its own output at its own path; no entry sits inside another output, or its top-level code would run there; no tree
 * script sits inside any output, or it would run itself.
 */
export function bundleProblems(outputs: BundleOutputs, dist: string): readonly string[] {
  const at = (path: string): string => posix.join(dist, path);
  const problems: string[] = [];
  for (const entry of BUNDLE_ENTRIES) {
    if (outputs[at(entry)]?.entryPoint !== at(entry)) problems.push(`${entry} has no bundle of its own at its own path`);
  }
  for (const [output, { entryPoint, inputs }] of Object.entries(outputs)) {
    for (const input of Object.keys(inputs)) {
      const entry = BUNDLE_ENTRIES.find((path) => at(path) === input);
      if (entry !== undefined && entryPoint !== input) {
        problems.push(`${output} holds the entry ${entry}, whose top-level code would run there`);
      }
      const script = TREE_SCRIPTS.find((path) => at(path) === input);
      if (script !== undefined) problems.push(`${output} holds ${script}, which would run itself in every run of it`);
    }
  }
  return problems;
}
