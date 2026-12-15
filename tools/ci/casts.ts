/**
 * The cast check: no TypeScript file the repo holds tells the compiler a type it did not prove. A cast (`x as Foo`,
 * `<Foo>x`, `as unknown as Foo`), a non-null assertion (`x!`) and `any` each turn a type check off where they stand,
 * so a wrong guess compiles and fails only at run time. Code narrows `unknown` with a type guard instead. `as const`
 * and `<const>` only narrow a literal and `satisfies` checks one, so they pass.
 */
import ts from 'typescript';

/** One text file: its path from the repo root with `/`, and its text. */
export interface TextFile {
  readonly path: string;
  readonly text: string;
}

export type CastRule = 'as cast' | 'angle-bracket cast' | 'non-null assertion' | 'any';

export interface CastHit {
  /** From the repo root, with `/`. */
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** From 1. */
  readonly column: number;
  readonly rule: CastRule;
}

/** The files the check reads: TypeScript sources and declarations. */
const TYPESCRIPT = /\.(?:ts|tsx|mts|cts)$/;

export function isTypeScriptPath(path: string): boolean {
  return TYPESCRIPT.test(path);
}

/** True for `const`, the one type an assertion may name: it narrows a literal and asserts nothing. */
function isConstType(type: ts.TypeNode): boolean {
  return ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === 'const';
}

function ruleOf(node: ts.Node): CastRule | undefined {
  if (ts.isAsExpression(node)) return isConstType(node.type) ? undefined : 'as cast';
  if (ts.isTypeAssertionExpression(node)) return isConstType(node.type) ? undefined : 'angle-bracket cast';
  if (ts.isNonNullExpression(node)) return 'non-null assertion';
  return node.kind === ts.SyntaxKind.AnyKeyword ? 'any' : undefined;
}

function scriptKindOf(path: string): ts.ScriptKind {
  return path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

/** Each cast, non-null assertion and `any` of one file, in source order. */
function fileHits(file: TextFile): readonly CastHit[] {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
  const hits: CastHit[] = [];
  const visit = (node: ts.Node): void => {
    const rule = ruleOf(node);
    if (rule !== undefined) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      hits.push({ path: file.path, line: line + 1, column: character + 1, rule });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** Every hit of the TypeScript files among `files`, file by file in the order given. */
export function castHits(files: readonly TextFile[]): readonly CastHit[] {
  return files.filter((file) => isTypeScriptPath(file.path)).flatMap(fileHits);
}

export function castHitLine(hit: CastHit): string {
  return `${hit.path}:${hit.line}:${hit.column}: ${hit.rule}`;
}
