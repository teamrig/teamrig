import { posix } from 'node:path';

/**
 * The layer boundaries of `src/`, checked over file text alone: what the core may import, who may import an
 * adapter, what an adapter may import, who may import a fake, which lines outside the adapters still name a tool,
 * which lines open a text someone outside wrote beyond its gateway, and which make or open a text of ours that may be
 * posted beyond its gate and what sends it. Each rule's count is held to the count measured at the base commit, or its
 * baseline in `tools/ci/boundaries.json` where lower, so it can fall but never rise; the tool names are the backlog of
 * the move into adapters.
 */

/** One source file: its path from the repo root with `/` separators, and its text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export const BOUNDARY_RULES = [
  { id: 'core-imports', title: 'imports from src/core into another src folder' },
  { id: 'adapter-reach', title: 'imports of an adapter by shipped code outside src/adapters and src/composition' },
  { id: 'adapter-imports', title: 'imports by an adapter beyond its own folder and the plugin API' },
  { id: 'fakes-reach', title: 'imports of src/testing by shipped code of src' },
  { id: 'tool-names', title: 'lines naming a tool outside src/adapters and src/composition' },
  { id: 'outside-text-reach', title: 'lines opening an outside text beyond the gateway' },
  { id: 'post-text-reach', title: 'names of the maker or the opener of a checked post beyond its gate and what sends one' },
] as const;

export type BoundaryRule = (typeof BOUNDARY_RULES)[number]['id'];

export interface BoundaryFinding {
  readonly rule: BoundaryRule;
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** The import's target from the repo root, the tools the line names, or the guarded function it names. */
  readonly detail: string;
}

const SRC = 'src/';
const CORE = 'src/core/';
const ADAPTERS = 'src/adapters/';
const COMPOSITION = 'src/composition/';
const TESTING = 'src/testing/';
const PLUGIN_API = 'src/plugin-api/index.ts';
const CONFORMANCE_KIT = 'src/conformance/index.ts';
const SPEC = /\.test\.ts$/;
/** A relative specifier after `from`, `import(` or a bare `import`. */
const RELATIVE_IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
/** No word boundary: `claudeSession` and `GITHUB_TOKEN` name a tool as much as the bare word does. */
const TOOL_NAME = /claude|codex|github|jira|grok/gi;

/** The files of `src/outside-text` with these names, each with its spec. */
function outsideTextFiles(...names: readonly string[]): ReadonlySet<string> {
  return new Set(names.flatMap((name) => [`src/outside-text/${name}.ts`, `src/outside-text/${name}.test.ts`]));
}

/** Where an outside text is opened: where the opener is made, the gateway and the hash. */
const OUTSIDE_TEXT_OPENERS = outsideTextFiles('outside-text', 'gateway', 'hash');
/** Where a checked post is made: where the maker is, and the gate. A fake or a spec elsewhere asks a gate for its post. */
const POST_MAKERS = outsideTextFiles('post-text', 'post-gate');
/**
 * Where a checked post is opened, besides what sends one: the files that make it, the hash, and the plugin API for the
 * connectors, whose spec lists each name it exports.
 */
const POST_OPENERS: ReadonlySet<string> = new Set([...POST_MAKERS, ...outsideTextFiles('hash'), PLUGIN_API, PLUGIN_API.replace(/\.ts$/, '.test.ts')]);
/** The folders of what sends a post, or stands in for what does. */
const POST_SENDERS: readonly string[] = [`${ADAPTERS}connectors/`, TESTING, 'src/conformance/'];

/** A function only some files may name. */
interface GuardedName {
  readonly rule: BoundaryRule;
  /** Grouped in two, so that its own line here is no finding. */
  readonly name: RegExp;
  readonly mayName: (path: string) => boolean;
}

const GUARDED_NAMES: readonly GuardedName[] = [
  { rule: 'outside-text-reach', name: /\bopen(?:OutsideText)\b/, mayName: (path) => OUTSIDE_TEXT_OPENERS.has(path) },
  { rule: 'post-text-reach', name: /\bchecked(?:PostText)\b/, mayName: (path) => POST_MAKERS.has(path) },
  { rule: 'post-text-reach', name: /\bopen(?:PostText)\b/, mayName: (path) => POST_OPENERS.has(path) || POST_SENDERS.some((folder) => path.startsWith(folder)) },
];

interface ImportLine {
  readonly line: number;
  /** The imported file, from the repo root. */
  readonly target: string;
}

function importsOf(file: SourceFile): readonly ImportLine[] {
  const folder = posix.dirname(file.path);
  return file.text.split('\n').flatMap((text, index) => [...text.matchAll(RELATIVE_IMPORT)].flatMap((match) => (match[1] === undefined ? [] : [{ line: index + 1, target: posix.join(folder, match[1]) }])));
}

/** The folder of the adapter a file belongs to (`src/adapters/<side>/<id>/`); a file above one answers for its own folder. */
function adapterFolder(path: string): string {
  const parts = path.split('/');
  return parts.length > 4 ? `${parts.slice(0, 4).join('/')}/` : `${posix.dirname(path)}/`;
}

/** The core stands alone; its specs may use the fakes. */
function coreAllows(file: SourceFile, target: string): boolean {
  return !target.startsWith('src/') || target.startsWith(CORE) || (SPEC.test(file.path) && target.startsWith(TESTING));
}

/**
 * An adapter sees its own folder and the plugin API's one file; its specs may use the fakes and the conformance kit's
 * one file, which an adapter's `contracts.test.ts` binds its contracts from.
 */
function adapterAllows(file: SourceFile, target: string): boolean {
  return target.startsWith(adapterFolder(file.path)) || target === PLUGIN_API || (SPEC.test(file.path) && (target.startsWith(TESTING) || target === CONFORMANCE_KIT));
}

/** What of `src` never ships: its specs and its fakes. */
function unshipped(path: string): boolean {
  return path.startsWith(SRC) && (SPEC.test(path) || path.startsWith(TESTING));
}

/**
 * Who may import an adapter: the adapters, the composition, and what never ships, the specs and fakes of `src`.
 * A command's spec drives the real adapter over a fake tool, so it needs the adapter's request shapes.
 */
function reachesAdapters(path: string): boolean {
  return unshipped(path) || [ADAPTERS, COMPOSITION].some((folder) => path.startsWith(folder));
}

/**
 * Whether a file is shipped code of `src`, which may import no fake: a fake may import an adapter, so a shipped file
 * importing one would reach an adapter by a road the adapter rule does not see.
 */
function mustReachNoFake(path: string): boolean {
  return path.startsWith(SRC) && !unshipped(path);
}

function importFindings(file: SourceFile): readonly BoundaryFinding[] {
  const inCore = file.path.startsWith(CORE);
  const inAdapter = file.path.startsWith(ADAPTERS);
  const mayReachAdapters = reachesAdapters(file.path);
  const mayReachFakes = !mustReachNoFake(file.path);
  return importsOf(file).flatMap(({ line, target }) => {
    const found = (rule: BoundaryRule): BoundaryFinding => ({ rule, path: file.path, line, detail: target });
    return [
      ...(inCore && !coreAllows(file, target) ? [found('core-imports')] : []),
      ...(!mayReachAdapters && target.startsWith(ADAPTERS) ? [found('adapter-reach')] : []),
      ...(inAdapter && !adapterAllows(file, target) ? [found('adapter-imports')] : []),
      ...(!mayReachFakes && target.startsWith(TESTING) ? [found('fakes-reach')] : []),
    ];
  });
}

/** Whether a file is shipped code the adapters must come to hold every tool's name for. */
function mustNameNoTool(path: string): boolean {
  return path.startsWith('src/') && !SPEC.test(path) && ![ADAPTERS, COMPOSITION, TESTING].some((folder) => path.startsWith(folder));
}

function toolNameFindings(file: SourceFile): readonly BoundaryFinding[] {
  if (!mustNameNoTool(file.path)) {
    return [];
  }
  return file.text.split('\n').flatMap((text, index) => {
    const names = [...new Set([...text.matchAll(TOOL_NAME)].map((match) => match[0].toLowerCase()))];
    return names.length === 0 ? [] : [{ rule: 'tool-names' as const, path: file.path, line: index + 1, detail: names.join(', ') }];
  });
}

/** An import, a call or a comment alike, and an alias too, as its import names the function: no other file needs the word. */
function guardedNameFindings(file: SourceFile): readonly BoundaryFinding[] {
  const guarded = GUARDED_NAMES.filter(({ mayName }) => !mayName(file.path));
  return file.text.split('\n').flatMap((text, index) =>
    guarded.flatMap(({ rule, name }) => {
      const named = name.exec(text)?.[0];
      return named === undefined ? [] : [{ rule, path: file.path, line: index + 1, detail: named }];
    }),
  );
}

/** Every finding in the files, in their order, a file's imports first, then its tool names, then its guarded names. */
export function boundaryFindings(files: readonly SourceFile[]): readonly BoundaryFinding[] {
  return files.flatMap((file) => [...importFindings(file), ...toolNameFindings(file), ...guardedNameFindings(file)]);
}

/** How many findings each rule has, every rule listed (one with none at 0), in the order of `BOUNDARY_RULES`. */
export function ruleCounts(findings: readonly BoundaryFinding[]): ReadonlyMap<BoundaryRule, number> {
  return new Map(BOUNDARY_RULES.map(({ id }) => [id, findings.filter((finding) => finding.rule === id).length]));
}

/** Each rule's count as the line a person reads, in the order of `BOUNDARY_RULES`. */
export function boundaryCounts(findings: readonly BoundaryFinding[]): readonly string[] {
  const counts = ruleCounts(findings);
  return BOUNDARY_RULES.map(({ id, title }) => `${counts.get(id) ?? 0} ${title}`);
}

/** The baseline file of the check, the field that holds each rule's count and the comment it opens with. */
export const BASELINE_FILE = {
  field: 'rules',
  comment:
    'The layer boundary check (tools/ci/boundaries-cli.ts): how many findings each rule has. A count may fall, never rise; `--write` records the counts and refuses a rise.',
} as const;

export function findingLine(finding: BoundaryFinding): string {
  return `${finding.path}:${finding.line}: ${finding.rule}: ${finding.detail}`;
}
