import { posix } from 'node:path';

/**
 * The layer boundaries of `src/`, checked over file text alone: what the core may import, who may import an
 * adapter, what an adapter may import, who may import a fake, which lines outside the adapters still name a tool,
 * which lines open a text someone outside wrote beyond its gateway, which make or open a text of ours that may be
 * posted beyond its gate and what sends it, and which could send a text out with no such check. Each rule's count is
 * held to the count measured at the base commit, or its baseline in `tools/ci/boundaries.json` where lower, so it can
 * fall but never rise; the tool names are the backlog of the move into adapters.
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
  { id: 'post-text-reach', title: 'names of what makes, gates or opens a checked post beyond its gate and what sends one' },
  { id: 'unchecked-send', title: 'ways to send a text out in shipped code of src not listed as a sender' },
] as const;

export type BoundaryRule = (typeof BOUNDARY_RULES)[number]['id'];

export interface BoundaryFinding {
  readonly rule: BoundaryRule;
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** The import's target from the repo root, the tools the line names, or the guarded words it holds. */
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
/** Where a post is made whose whole is not checked, as an outsider wrote the rest: the gate, and the reply that writes it back. */
const POST_REWRITERS: ReadonlySet<string> = new Set([...outsideTextFiles('post-gate'), 'src/issues/reply.ts']);
/** Where a gate is built: one that knows the team, for what a command posts, and one that knows none, for the cases and the fakes. */
const GATE_BUILDERS: ReadonlySet<string> = new Set([...outsideTextFiles('post-gate', 'case-post'), 'src/cli/team-post-gate.ts']);
/** Where a post of no team's gate is asked for: the plugin API hands it on, and a conformance case posts it. */
const CASE_POSTERS: ReadonlySet<string> = new Set([...outsideTextFiles('case-post'), PLUGIN_API, PLUGIN_API.replace(/\.ts$/, '.test.ts')]);

/** Words only some files may name. */
interface GuardedName {
  readonly rule: BoundaryRule;
  /** A function's name is grouped in two, so that its own line here is no finding. */
  readonly name: RegExp;
  readonly mayName: (path: string) => boolean;
}

/** A way to send a text out of the host. */
interface SendWay {
  readonly word: RegExp;
  /** The shipped files that may use it, each with why; an entry ending in `/` is a folder. */
  readonly users: readonly string[];
}

/**
 * Every way shipped code sends a text out with no checked post in its type, and who may use it. A new sender either
 * takes a checked post, as a connector does, or is added here with its reason, where a reviewer sees it. It reads
 * words alone: an alias of `fetch`, or a client reached through an inferred type, is not seen.
 */
const SEND_WAYS: readonly SendWay[] = [
  {
    // The lookahead passes over a port's own `fetch(dir: string)`, which is git's.
    word: /(?<![.\w])fetch\((?!\w+: )|\bglobalThis\.fetch\b/,
    users: [
      'src/core/http.ts', // The client every connector's request goes through.
      'src/core/webhook.ts', // The webhook, whose callers are held below.
      'src/package-guard/registry.ts', // Package names and versions, to the package registry.
      'src/serve/node-listener.ts', // The loopback address alone.
    ],
  },
  {
    word: /(?:\bfrom|\bimport\s*\(?)\s*['"](?:(?:node:)?(?:https?|http2|net|tls|dgram)|undici)['"]/,
    users: [
      'src/serve/hook-client-node.ts', // The loopback address alone.
      'src/serve/node-listener.ts', // Listens on the loopback address alone.
    ],
  },
  {
    word: /\bwebhook\.post\(/,
    users: [
      'src/core/webhook.ts', // Wraps the port to hold it to https.
      'src/cli/commands/exec.ts', // Asks the secret scanner about the line first.
      'src/cli/login-page.ts', // The page's text is teamrig's own.
    ],
  },
  {
    word: /\bChatPort\b/,
    users: [
      `${ADAPTERS}connectors/`, // A chat connector is what sends.
      'src/chat/new-credential.ts', // Sends a new credential's one test notice, teamrig's own text, once its shape is checked.
      'src/chat/service.ts', // Sends every other message, once its shape is checked.
      'src/chat/start.ts', // Starts the connectors and hands them to the service.
      'src/composition/chat-ports.ts', // Makes them from the config.
      'src/outside-text/held-chat.ts', // Holds what comes in as outside text.
      'src/plugin-api/chat.ts', // The type, and below the two files that pass it on.
      'src/plugin-api/connector.ts',
      PLUGIN_API,
    ],
  },
  {
    word: /\bmethod: '(?:POST|PUT|PATCH|DELETE)'/,
    users: [
      `${ADAPTERS}connectors/`, // Opens the checked post it sends.
      'src/core/http.ts', // The request's type.
      'src/core/webhook.ts', // The webhook, whose callers are held above.
      'src/package-guard/registry.ts', // Asks for the advisories of package versions.
      'src/serve/hook-client.ts', // The loopback address alone, as the next one.
      'src/serve/node-listener.ts',
    ],
  },
];

/** Holds shipped code alone: a spec, a fake and a tool of this repo send nothing for a team. */
function sendGuard({ word, users }: SendWay): GuardedName {
  const uses = (path: string): boolean => users.some((user) => (user.endsWith('/') ? path.startsWith(user) : path === user));
  return { rule: 'unchecked-send', name: word, mayName: (path) => !path.startsWith(SRC) || unshipped(path) || uses(path) };
}

const GUARDED_NAMES: readonly GuardedName[] = [
  { rule: 'outside-text-reach', name: /\bopen(?:OutsideText)\b/, mayName: (path) => OUTSIDE_TEXT_OPENERS.has(path) },
  { rule: 'post-text-reach', name: /\bchecked(?:PostText)\b/, mayName: (path) => POST_MAKERS.has(path) },
  { rule: 'post-text-reach', name: /\bopen(?:PostText)\b/, mayName: (path) => POST_OPENERS.has(path) || POST_SENDERS.some((folder) => path.startsWith(folder)) },
  { rule: 'post-text-reach', name: /\brewritten(?:Post)\b/, mayName: (path) => POST_REWRITERS.has(path) },
  { rule: 'post-text-reach', name: /\bpost(?:Gate)\b/, mayName: (path) => GATE_BUILDERS.has(path) || path.startsWith(TESTING) },
  { rule: 'post-text-reach', name: /\bcase(?:Post)\b/, mayName: (path) => CASE_POSTERS.has(path) || path.startsWith('src/conformance/') },
  ...SEND_WAYS.map(sendGuard),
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
