import { dirname, posix, resolve } from 'node:path';
import ts from 'typescript';

/** Where the built plugin code sits and the source it is built from, as absolute paths. */
export interface BuiltFrom {
  readonly dist: string;
  readonly source: string;
}

/** A path with forward slashes, the form TypeScript gives file names in. */
function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

/**
 * The source file a mod import of built code stands for: `<dist>/mod/x.js` is `<source>/mod/x.ts`. Undefined for
 * any other path, so the import resolves as TypeScript would resolve it.
 */
export function sourceOf(importedPath: string, dirs: BuiltFrom): string | undefined {
  const path = slashed(importedPath);
  const dist = `${slashed(dirs.dist).replace(/\/$/, '')}/`;
  if (!path.startsWith(dist) || !path.endsWith('.js')) {
    return undefined;
  }
  return `${slashed(dirs.source).replace(/\/$/, '')}/${path.slice(dist.length, -'.js'.length)}.ts`;
}

/**
 * The mod's typecheck: the files and options of `configPath`, with every relative import of built code checked
 * against its source instead. The mod imports `../dist/*.js` because the engine runs it beside the built plugin, and
 * a Bundler or NodeNext resolution would take a built `.js` file in the same pass as `.ts` (untyped, or stale), so
 * this resolves those imports itself; every other import resolves under the config's own options.
 */
export function modDiagnostics(configPath: string, dirs: BuiltFrom): readonly ts.Diagnostic[] {
  const configErrors: ts.Diagnostic[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      configErrors.push(diagnostic);
    },
  });
  if (parsed === undefined) {
    return configErrors;
  }
  if (parsed.errors.length > 0) {
    return parsed.errors;
  }
  const host = ts.createCompilerHost(parsed.options);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, parsed.options);
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, options, containingSourceFile) =>
    literals.map((literal) => {
      const name = literal.text;
      const source = name.startsWith('.') ? sourceOf(posix.join(slashed(dirname(containingFile)), name), dirs) : undefined;
      if (source !== undefined && host.fileExists(source)) {
        return { resolvedModule: { resolvedFileName: source, extension: ts.Extension.Ts, isExternalLibraryImport: false } };
      }
      const mode = ts.getModeForUsageLocation(containingSourceFile, literal, options);
      return ts.resolveModuleName(name, containingFile, options, host, cache, redirected, mode);
    });
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    host,
    configFileParsingDiagnostics: ts.getConfigFileParsingDiagnostics(parsed),
  });
  return ts.getPreEmitDiagnostics(program);
}

/** The built plugin and its source under a checkout's root. */
export function builtFromUnder(root: string, distDir: string): BuiltFrom {
  return { dist: resolve(root, distDir), source: resolve(root, 'src') };
}

/** Diagnostics as `tsc` prints them, file, line and code first. */
export function formatDiagnostics(diagnostics: readonly ts.Diagnostic[], root: string): string {
  return ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  });
}
