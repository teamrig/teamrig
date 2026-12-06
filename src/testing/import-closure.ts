import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

export interface ImportClosure {
  /** Every file reached, relative to `root`, with forward slashes. */
  readonly files: readonly string[];
  /** Each import of something that is not a relative file: `node:` modules and packages alike. */
  readonly outside: readonly string[];
}

/**
 * Follows every import from `entry` (static, `import type`, `export ... from`, side-effect and
 * dynamic), the way TypeScript itself finds them, so comments and strings never count. A spec of a
 * folder that must run without Node built-ins (the read side, the public interface) asserts that
 * `outside` is empty.
 */
export function importClosure(entry: string, root: string, readText: (file: string) => string): ImportClosure {
  const seen = new Set<string>();
  const outside: string[] = [];
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const { fileName } of ts.preProcessFile(readText(file), true, true).importedFiles) {
      if (fileName.startsWith('./') || fileName.startsWith('../')) {
        queue.push(resolve(dirname(file), fileName));
      } else {
        outside.push(`${relative(root, file).replaceAll('\\', '/')} imports ${fileName}`);
      }
    }
  }
  return { files: [...seen].map((file) => relative(root, file).replaceAll('\\', '/')).sort(), outside };
}

/** The relative files a module's own load evaluates: its static imports and re-exports, never `import type` or `export type`. */
function loadedImportsOf(text: string): string[] {
  const source = ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return source.statements.flatMap((statement) => {
    const loads =
      (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true) ||
      (ts.isExportDeclaration(statement) && !statement.isTypeOnly);
    const specifier = loads ? statement.moduleSpecifier : undefined;
    return specifier !== undefined && ts.isStringLiteral(specifier) && (specifier.text.startsWith('./') || specifier.text.startsWith('../')) ? [specifier.text] : [];
  });
}

/**
 * The files Node evaluates when it imports `entry`, relative to `root`: static imports and re-exports, followed the way
 * type stripping leaves them, so `import type` and `export type` load nothing, while `import { type A }` still loads
 * its module. A dynamic `import()` is not followed, as it loads only when its code runs: a spec of what a hook run
 * loads (T6351) asserts a member's module stays out of this closure and is reached only by its `import()`.
 */
export function loadedClosure(entry: string, root: string, readText: (file: string) => string): readonly string[] {
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const specifier of loadedImportsOf(readText(file))) {
      queue.push(resolve(dirname(file), specifier));
    }
  }
  return [...seen].map((file) => relative(root, file).replaceAll('\\', '/')).sort();
}
