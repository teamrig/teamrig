import { basename, dirname, join, posix, relative, sep } from 'node:path';
import ts from 'typescript';

/**
 * The plugin API's exported surface as flat entries (T6419): each export of `src/plugin-api/index.ts`, and each member
 * of every named type an adapter can reach from them, declared in the repo. A key is `Name` for an export or a type
 * alias and `Name.member` for a member, so a rename shows as one entry gone and one new, and a member made required
 * as its `optional` turned false.
 */
export interface SurfaceEntry {
  readonly optional: boolean;
  readonly text: string;
}

export type Surface = Readonly<Record<string, SurfaceEntry>>;

/** The entry file whose exports are the plugin API, from the repo root. */
export const API_ENTRY = 'src/plugin-api/index.ts';

/**
 * Whole types, each repo type qualified by its file so two of one name print apart; `print` swaps that file, which
 * holds the machine's own folders, for the type's key.
 */
const PRINT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;

/**
 * A qualified name as the compiler prints it: `import("<file without extension>").Name`, with a resolution-mode
 * attribute after the file when an ES module names a type (`import("<file>", { with: { "resolution-mode": "import" } })`).
 */
const QUALIFIED = /import\("([^"]+)"(?:, \{ with: \{ "resolution-mode": "(?:import|require)" \} \})?\)\.([A-Za-z_$][\w$]*)/gu;

/** The compiler's own path form: forward slashes on every OS, which its Windows config reader asserts. */
function compilerPath(path: string): string {
  return path.split(sep).join(posix.sep);
}

/** A source file's name as a qualified print shows it, extension dropped. */
function printedFile(fileName: string): string {
  return fileName.replace(/(\.d)?\.[cm]?tsx?$/u, '');
}

/** Reads the surface of `entry` under the repo's own compiler options (`tsconfig.json` beside `root`). */
export function readSurface(root: string, entry = API_ENTRY): Surface {
  const configPath = compilerPath(join(root, 'tsconfig.json'));
  const read = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  if (read.error !== undefined) {
    throw new Error(`cannot read ${configPath}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`);
  }
  const { options } = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath));
  const entryPath = compilerPath(join(root, entry));
  const program = ts.createProgram([entryPath], options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entryPath);
  const module = source === undefined ? undefined : checker.getSymbolAtLocation(source);
  if (module === undefined) {
    throw new Error(`${entry} is no module the compiler can read`);
  }
  const exports = checker.getExportsOfModule(module);
  if (exports.length === 0) {
    throw new Error(`${entry} exports nothing, so it is no plugin API`);
  }
  return new SurfaceReader(checker, root).read(exports);
}

/** Walks the exports and every named repo type they reach, each once. */
class SurfaceReader {
  private readonly entries = new Map<string, SurfaceEntry>();
  private readonly seen = new Set<ts.Symbol>();
  private readonly queue: ts.Symbol[] = [];
  private readonly names = new Map<ts.Symbol, string>();
  private readonly taken = new Set<string>();
  /** Each named type's key by its printed file and own name, for `print`. */
  private readonly printed = new Map<string, string>();
  private readonly checker: ts.TypeChecker;
  private readonly root: string;

  constructor(checker: ts.TypeChecker, root: string) {
    this.checker = checker;
    this.root = root;
  }

  read(exports: readonly ts.Symbol[]): Surface {
    for (const exported of exports) {
      this.readExport(exported);
    }
    for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
      this.readNamed(next);
    }
    return Object.fromEntries([...this.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  private readExport(exported: ts.Symbol): void {
    const symbol = this.resolved(exported);
    const declaration = symbol.declarations?.[0];
    if (declaration === undefined) {
      return;
    }
    if ((symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) !== 0) {
      this.enqueue(symbol, exported.name);
      return;
    }
    const type = this.checker.getTypeOfSymbolAtLocation(symbol, declaration);
    if ((symbol.flags & ts.SymbolFlags.Class) !== 0) {
      this.enqueue(symbol, exported.name);
    }
    this.reach(type, new Set());
    this.entries.set(exported.name, { optional: false, text: this.print(type) });
  }

  private readNamed(symbol: ts.Symbol): void {
    const name = this.nameOf(symbol);
    const declaration = symbol.declarations?.[0];
    if (declaration === undefined) {
      return;
    }
    if (ts.isTypeAliasDeclaration(declaration)) {
      const type = this.checker.getTypeAtLocation(declaration.type);
      this.reach(type, new Set());
      this.entries.set(name, { optional: false, text: this.print(type, ts.TypeFormatFlags.InTypeAlias) });
      if ((type.flags & ts.TypeFlags.Object) === 0 || type.aliasSymbol !== undefined) {
        return;
      }
    }
    const declared = this.checker.getDeclaredTypeOfSymbol(symbol);
    if (!this.entries.has(name)) {
      this.entries.set(name, { optional: false, text: ts.isClassDeclaration(declaration) ? 'class' : 'interface' });
    }
    this.readMembers(name, declared, declaration);
  }

  private readMembers(name: string, type: ts.Type, at: ts.Node): void {
    for (const property of this.checker.getPropertiesOfType(type)) {
      const propertyType = this.checker.getTypeOfSymbolAtLocation(property, at);
      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0;
      this.reach(propertyType, new Set());
      this.entries.set(`${name}.${property.name}`, { optional, text: this.print(propertyType) });
    }
    for (const [index, signature] of this.checker.getSignaturesOfType(type, ts.SignatureKind.Call).entries()) {
      this.reachSignature(signature, new Set());
      this.entries.set(`${name}(${index})`, { optional: false, text: this.keyed(this.checker.signatureToString(signature, undefined, PRINT)) });
    }
  }

  /** Queues each named repo type `type` names, through unions, generics, signatures and inline object members. */
  private reach(type: ts.Type, path: Set<ts.Type>): void {
    if (path.has(type)) {
      return;
    }
    path.add(type);
    const named = type.aliasSymbol ?? type.getSymbol();
    if (named !== undefined && this.isRepoNamed(named)) {
      this.enqueue(named);
    }
    for (const argument of type.aliasTypeArguments ?? []) {
      this.reach(argument, path);
    }
    if (type.isUnionOrIntersection()) {
      type.types.forEach((member) => this.reach(member, path));
    }
    if ((type.flags & ts.TypeFlags.Object) !== 0 && this.isReference(type)) {
      this.checker.getTypeArguments(type).forEach((argument) => this.reach(argument, path));
    }
    if (named === undefined || !this.isRepoNamed(named)) {
      for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        this.reachSignature(signature, path);
      }
      if ((type.flags & ts.TypeFlags.Object) !== 0 && named?.flags !== undefined && (named.flags & ts.SymbolFlags.TypeLiteral) !== 0) {
        for (const property of type.getProperties()) {
          const declaration = property.valueDeclaration ?? property.declarations?.[0];
          if (declaration !== undefined) {
            this.reach(this.checker.getTypeOfSymbolAtLocation(property, declaration), path);
          }
        }
      }
    }
    path.delete(type);
  }

  private reachSignature(signature: ts.Signature, path: Set<ts.Type>): void {
    for (const parameter of signature.getParameters()) {
      const declaration = parameter.valueDeclaration ?? parameter.declarations?.[0];
      if (declaration !== undefined) {
        this.reach(this.checker.getTypeOfSymbolAtLocation(parameter, declaration), path);
      }
    }
    this.reach(signature.getReturnType(), path);
  }

  private isReference(type: ts.Type): type is ts.TypeReference {
    return 'objectFlags' in type && typeof type.objectFlags === 'number' && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
  }

  /** Whether `symbol` is an interface, class or type alias declared in the repo's own code, not a library's. */
  private isRepoNamed(symbol: ts.Symbol): boolean {
    if ((symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.TypeAlias)) === 0) {
      return false;
    }
    const file = symbol.declarations?.[0]?.getSourceFile().fileName;
    if (file === undefined) {
      return false;
    }
    const inRepo = relative(this.root, file);
    return !inRepo.startsWith('..') && !inRepo.split(/[\\/]/).includes('node_modules');
  }

  private enqueue(symbol: ts.Symbol, exportedAs?: string): void {
    if (this.seen.has(symbol)) {
      return;
    }
    this.seen.add(symbol);
    this.nameOf(symbol, exportedAs);
    this.queue.push(symbol);
  }

  /** The key a named type goes by: its exported or own name, with its file's name when two types share one. */
  private nameOf(symbol: ts.Symbol, preferred?: string): string {
    const known = this.names.get(symbol);
    if (known !== undefined) {
      return known;
    }
    const own = preferred ?? symbol.name;
    const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? '';
    const name = this.taken.has(own) ? `${basename(file, '.ts')}:${own}` : own;
    this.taken.add(name);
    this.names.set(symbol, name);
    this.printed.set(`${printedFile(file)}\0${symbol.name}`, name);
    return name;
  }

  private resolved(symbol: ts.Symbol): ts.Symbol {
    return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? this.checker.getAliasedSymbol(symbol) : symbol;
  }

  private print(type: ts.Type, flags = ts.TypeFormatFlags.None): string {
    return this.keyed(this.checker.typeToString(type, undefined, PRINT | flags));
  }

  /** `text` with each qualified name swapped for its type's key, or its bare name for a type outside the walk. */
  private keyed(text: string): string {
    return text.replace(QUALIFIED, (_whole, file: string, name: string) => this.printed.get(`${file}\0${name}`) ?? name);
  }
}
