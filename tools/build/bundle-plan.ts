import { isBuiltin } from 'node:module';
import { posix } from 'node:path';

// What the bundle step (bundle.ts) builds and what it refuses (T8033). Each script a hook, a worker thread or the
// status line runs by its path is rebuilt in place as one file holding all it may import, so a hook run opens one file
// per entry, not the hundreds of the tsc tree (with esbuild's splitting, one chunk per set of lazy importers made it
// about 200). A lazy import stays lazy inside the file: its module runs only when the import does. tsc's tree stays
// beside the bundles: the mod imports dist/mod/*.js, the kit launcher's integrity list covers every file, and the tree
// scripts and modules below load from it.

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

/**
 * Lazily imported modules that import packages. esbuild without splitting keeps a lazy module's code lazy but hoists
 * its package imports to the top of the bundle, so every run would load them. A bundle imports these from the tsc tree
 * instead: kit-sigstore's @sigstore packages load only when `kit update` checks an attestation. Besides its packages,
 * each imports only pure helpers, so the tree's copy of a helper holds no state the bundled copy would miss.
 */
export const TREE_MODULES: readonly string[] = ['kit/kit-sigstore.js'];

/** Every module a bundle imports from the tsc tree rather than inlines. */
export const TREE_IMPORTS: readonly string[] = [...TREE_SCRIPTS, ...TREE_MODULES];

/** The specifier a bundle carries for a tree import until its folder is known: each output names it from itself. */
export const TREE_PREFIX = 'teamrig-tree:';

/** The specifier an output at `output` imports tree module `script` with, both relative to the dist. */
export function treeSpecifier(output: string, script: string): string {
  const path = posix.relative(posix.dirname(output), script);
  return path.startsWith('.') ? path : `./${path}`;
}

/** An output's text, each tree placeholder replaced by the specifier from that output; throws on a non-tree module. */
export function withTreeSpecifiers(text: string, output: string): string {
  return text.replace(/(["'])teamrig-tree:([^"']+)\1/g, (_whole, quote: string, script: string) => {
    if (!TREE_IMPORTS.includes(script)) {
      throw new Error(`${output} imports ${script} from the tree, which is no tree script or module`);
    }
    return `${quote}${treeSpecifier(output, script)}${quote}`;
  });
}

/** An import as esbuild's metafile records it: an input's path, or the specifier of an external one. */
export interface MetafileImport {
  readonly path: string;
  readonly kind: string;
  readonly external?: boolean;
}

/** An output in esbuild's metafile: the entry it was built for, the modules in it, and what it imports. */
export interface MetafileOutput {
  readonly entryPoint?: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly imports: readonly MetafileImport[];
}

/** The part of esbuild's metafile the check reads: each module's imports, and each output. */
export interface BundleMetafile {
  readonly inputs: Readonly<Record<string, { readonly imports: readonly MetafileImport[] }>>;
  readonly outputs: Readonly<Record<string, MetafileOutput>>;
}

/** Whether an import loads a package as the module starts: static, external, neither Node.js's nor a tree import. */
function isTopPackage(imported: MetafileImport): boolean {
  return (
    imported.external === true &&
    imported.kind === 'import-statement' &&
    !imported.path.startsWith(TREE_PREFIX) &&
    !isBuiltin(imported.path)
  );
}

/** The packages an entry loads through static imports alone, following its modules' static imports from the entry. */
function staticPackages(inputs: BundleMetafile['inputs'], entry: string): ReadonlySet<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const pending = [entry];
  for (let module = pending.pop(); module !== undefined; module = pending.pop()) {
    if (seen.has(module)) continue;
    seen.add(module);
    for (const imported of inputs[module]?.imports ?? []) {
      if (isTopPackage(imported)) packages.add(imported.path);
      else if (imported.external !== true && imported.kind === 'import-statement') pending.push(imported.path);
    }
  }
  return packages;
}

/**
 * Why a bundle cannot ship, or none. `dist` is the dist folder as the metafile's paths start with it. Every entry has
 * its own output at its own path; no entry sits inside another output, or its top-level code would run there; no tree
 * script or module sits inside any output; and no output loads a package at its top that its entry reaches only
 * through a lazy import, where esbuild hoists a lazy module's package imports.
 */
export function bundleProblems(metafile: BundleMetafile, dist: string): readonly string[] {
  const at = (path: string): string => posix.join(dist, path);
  const problems: string[] = [];
  for (const entry of BUNDLE_ENTRIES) {
    if (metafile.outputs[at(entry)]?.entryPoint !== at(entry)) problems.push(`${entry} has no bundle of its own at its own path`);
  }
  for (const [output, { entryPoint, inputs, imports }] of Object.entries(metafile.outputs)) {
    for (const input of Object.keys(inputs)) {
      const entry = BUNDLE_ENTRIES.find((path) => at(path) === input);
      if (entry !== undefined && entryPoint !== input) {
        problems.push(`${output} holds the entry ${entry}, whose top-level code would run there`);
      }
      const script = TREE_SCRIPTS.find((path) => at(path) === input);
      if (script !== undefined) problems.push(`${output} holds ${script}, which would run itself in every run of it`);
      const module = TREE_MODULES.find((path) => at(path) === input);
      if (module !== undefined) problems.push(`${output} holds ${module}, whose packages would load in every run of it`);
    }
    if (entryPoint === undefined) continue;
    const reached = staticPackages(metafile.inputs, entryPoint);
    for (const imported of imports.filter(isTopPackage)) {
      if (!reached.has(imported.path)) {
        problems.push(
          `${output} loads ${imported.path} at its top, which ${posix.relative(dist, entryPoint)} reaches only through a lazy import`,
        );
      }
    }
  }
  return problems;
}
