import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

/**
 * The files Node loads when it starts `entry`, relative to `root` with forward slashes, sorted: every relative module a
 * static value import or re-export reaches. `import type` and `export type` load nothing once types are stripped, and a
 * dynamic `import()` loads only when it runs, so neither counts, where importClosure.ts counts both. An import whose
 * names are all inline `type` ones (`import { type A } from`) still counts: Node keeps it as `import {} from`, which
 * loads the module. A spec of a hook asserts what its start may load (T6807).
 */
export function loadClosure(entry: string, root: string, readText: (file: string) => string): readonly string[] {
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const specifier of loadedSpecifiers(ts.createSourceFile(file, readText(file), ts.ScriptTarget.Latest, false))) {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        queue.push(resolve(dirname(file), specifier));
      }
    }
  }
  return [...seen].map((file) => relative(root, file).replaceAll('\\', '/')).sort();
}

/** The modules a file's top-level statements load: value imports, side-effect imports and value re-exports. */
function loadedSpecifiers(source: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true && ts.isStringLiteral(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  return specifiers;
}
