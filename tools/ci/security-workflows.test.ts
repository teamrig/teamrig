import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { TEST_SYSTEMS } from './change-kind.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
// GitHub runs a workflow file under either extension, so a `.yaml` one is held to every rule below too.
const workflows: ReadonlyMap<string, string> = new Map(
  readdirSync(new URL('.github/workflows/', root))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, read(`.github/workflows/${name}`)]),
);

/**
 * An outside pull request's CI runs with no maintainer's click in front of it (T4648), so the rules that stand in for
 * that click say so where they fail.
 */
const REVIEWED = 'outside pull requests run CI with no maintainer click, so any change to this rule needs a security review first';

/** A line of a workflow file as this spec reads it. */
interface WorkflowLine {
  /** The line as written, its trailing carriage return dropped. */
  readonly source: string;
  /** The line with its comment cut, or '' for a line of a block scalar's text. */
  readonly kept: string;
  /** Whether the line is the text of a block scalar (`run: |`), which no check reads as keys. */
  readonly body: boolean;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
/** The indent of a line's content: past a list item's `- `. */
const contentIndentOf = (line: string): number => indentOf(line) + (/^\s*- /.test(line) ? 2 : 0);
/** Where a line's comment starts, as GitHub reads it: a `#` at the line's start or after a space; -1 for none. */
const commentAt = (line: string): number => line.search(/(?:^|\s)#/);

/**
 * The one line shape the checks read: an indent of two-space steps, then a plain key (with a list item's `- ` before
 * it or not) and its value, or a list item's bare value. Groups: 1 indent, 2 the `- `, 3 key, 4 its value, 5 an item.
 */
const SHAPE = /^((?: {2})*)(- )?(?:([A-Za-z_][\w-]*):(?: (.*))?|(.+))$/;
/** A block scalar's header (`|`, `>-`, `|+`): the deeper lines below it are its text. */
const BLOCK_SCALAR = /^[|>][-+]?$/;
/**
 * The keys whose value may be a block scalar: a step's script, CodeQL's config, and a condition's expression (a long
 * `if: >-`), none read as workflow keys.
 */
const TEXT_KEYS: ReadonlySet<string> = new Set(['run', 'config', 'if']);
/** Printable ASCII only: no tab, lone carriage return or Unicode line break can split a line where YAML would. */
const PRINTABLE = /^[\x20-\x7e]*$/;

/** The scalar a line holds: a key's value or a list item's, '' for a key that opens a block. */
const scalarOf = (kept: string): string => {
  const parts = SHAPE.exec(kept);
  return (parts?.[4] ?? parts?.[5] ?? '').trim();
};

/** Each line of a workflow, its comment cut and a block scalar's text marked, so no check reads a script as keys. */
function readLines(text: string): readonly WorkflowLine[] {
  let textOver: number | undefined;
  return text.split('\n').map((line) => {
    const source = line.replace(/\r$/, '');
    if (textOver !== undefined && (source.trim() === '' || indentOf(source) > textOver)) return { source, kept: '', body: true };
    textOver = undefined;
    const at = commentAt(source);
    const kept = (at === -1 ? source : source.slice(0, at)).trimEnd();
    if (BLOCK_SCALAR.test(scalarOf(kept))) textOver = contentIndentOf(kept);
    return { source, kept, body: false };
  });
}

/** A workflow's lines as its keys read: comments cut, and '' for each line of a block scalar's text. */
const structuralLines = (text: string): readonly string[] => readLines(text).map(({ kept }) => kept);

/** Why a plain value is outside the shape, or undefined when it is in it. */
function valueFault(value: string): string | undefined {
  if (value === '') return undefined;
  if (value.startsWith('"')) return /^"[^"]*"$/.test(value) ? undefined : 'a double-quoted value that does not end on its line';
  if (value.startsWith("'")) return /^'(?:[^']|'')*'$/.test(value) ? undefined : 'a single-quoted value that does not end on its line';
  if (value.startsWith('[')) return /^\[[^[\]{}]*\]$/.test(value) ? undefined : 'a flow list that nests or does not end on its line';
  // An empty flow map holds no key, so `permissions: {}` (no permission at all) reads as it is written.
  if (/^[{}]/.test(value)) return value === '{}' ? undefined : 'a flow map';
  if (/^(?:[&*!%@`?:,#|>]|-(?: |$))/.test(value)) return 'an anchor, alias, tag, block scalar or other YAML marker';
  if (/:(?: |$)/.test(value)) return 'a `: ` inside a plain value';
  return undefined;
}

/** One `key: value` of a flat flow map: a plain key, and a quoted or plain value holding no flow or YAML marker. */
const FLOW_ENTRY = String.raw`[A-Za-z_][\w-]*: (?:'[^']*'|"[^"]*"|[^\s{}[\],'":#&*!|>%@\x60?-][^{}[\],'":#]*?)`;
/** A flow map on one line whose every entry is a FLOW_ENTRY: no nesting, so no key hides inside it. */
const FLAT_FLOW_MAP = new RegExp(`^\\{ ?${FLOW_ENTRY}(?:, ${FLOW_ENTRY})* ?\\}$`);

/**
 * Why one uncommented line, outside a block scalar's text, is outside the shape; undefined when it is in it. A plain
 * value may hold `{` and `}` past its first character (a shell's `${VAR:+..}`): YAML reads a flow map only where a
 * value starts with `{`. The one flow map read is a flat one as an item of a matrix's `exclude:`, which can only drop a
 * combination, never add a runner or a step (a matrix `include:` stays refused where a runner reads the matrix).
 */
function structureFault(source: string, kept: string, room: number, parent: string | undefined): string | undefined {
  const comment = commentAt(source);
  if (comment !== -1 && /['"]/.test(source.slice(0, comment))) return 'a quote before a ` #`, which may sit inside a quoted value';
  if (kept.includes('\\')) return 'a backslash, which may be a YAML escape';
  const parts = SHAPE.exec(kept);
  const [, indent = '', dash, key, value, item] = parts ?? [];
  if (parts === null || (key === undefined && dash === undefined)) return 'not a plain key or a list item at a two-space indent';
  if (indent.length > room) return `an indent past ${room}`;
  const scalar = (value ?? item ?? '').trim();
  if (BLOCK_SCALAR.test(scalar)) return key !== undefined && TEXT_KEYS.has(key) ? undefined : 'a block scalar outside run:, config: and if:';
  if (item !== undefined && parent === 'exclude' && FLAT_FLOW_MAP.test(scalar)) return undefined;
  return valueFault(scalar);
}

/** A key that opens a block, and the indent of its content's parent line. */
interface Opener {
  readonly indent: number;
  readonly key: string;
}

/**
 * The lines of a workflow outside the one YAML shape the checks below read, as `<line>: <why>: <text>`. GitHub
 * accepts YAML in more forms (quoted or escaped keys, flow maps, deeper indents, anchors), each of which could carry
 * a runner, an action or a trigger past a check that reads lines; so a file in any other form fails, and the checks
 * hold for every file that passes.
 */
function shapeFaults(text: string): readonly string[] {
  const faults: string[] = [];
  let room = 0;
  const openers: Opener[] = [];
  for (const [at, { source, kept, body }] of readLines(text).entries()) {
    if (!body && kept !== '') {
      while ((openers.at(-1)?.indent ?? -1) >= indentOf(kept)) openers.pop();
    }
    const fault = !PRINTABLE.test(source)
      ? 'a character outside printable ASCII'
      : body || kept === ''
        ? undefined
        : structureFault(source, kept, room, openers.at(-1)?.key);
    if (fault !== undefined) faults.push(`${at + 1}: ${fault}: ${source.trim()}`);
    if (!body && kept !== '') {
      room = contentIndentOf(kept) + (kept.endsWith(':') ? 2 : 0);
      const opens = /^\s*(?:- )?([A-Za-z_][\w-]*):$/.exec(kept)?.[1];
      if (opens !== undefined) openers.push({ indent: contentIndentOf(kept), key: opens });
    }
  }
  return faults;
}

const unquoted = (word: string): string => word.trim().replace(/^(['"])(.*)\1$/, '$2');
const listOf = (flow: string): readonly string[] => flow.split(',').map(unquoted);

/**
 * The events that start a workflow, from its top-level `on:` in the inline (`on: push`, `on: [push, pull_request]`),
 * list (`- push`) or map (`push:`, `pull_request: {}`) form. Undefined when it cannot be read (no `on:`, two of them,
 * a flow map, an odd indent), which a caller counts as running a pull request's code: the rules fail closed.
 */
function triggersOf(text: string): readonly string[] | undefined {
  const lines = structuralLines(text);
  const starts = lines.flatMap((line, at) => (/^(?:on|"on"|'on'):/.test(line) ? [at] : []));
  const [start] = starts;
  if (start === undefined || starts.length > 1) return undefined;
  const event = /^[a-z_]+$/;
  const inline = (lines[start] ?? '').replace(/^[^:]+:/, '').trim();
  if (inline !== '') {
    const flow = /^\[(.*)\]$/.exec(inline)?.[1];
    const events = flow === undefined ? [unquoted(inline)] : listOf(flow);
    return events.every((name) => event.test(name)) ? events : undefined;
  }
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue;
    if (indentOf(line) === 0) break;
    body.push(line);
  }
  const [first] = body;
  if (first === undefined) return undefined;
  const indent = indentOf(first);
  const key = first.trimStart().startsWith('-') ? /^\s*-\s*(\S+)$/ : /^\s*([^\s:]+):(?:\s.*)?$/;
  const events: string[] = [];
  for (const line of body) {
    if (indentOf(line) > indent) continue;
    const name = indentOf(line) === indent ? key.exec(line)?.[1] : undefined;
    if (name === undefined || !event.test(unquoted(name))) return undefined;
    events.push(unquoted(name));
  }
  return events;
}

/**
 * The events that start only main's own code, on a push by someone with write access, a schedule or a maintainer's
 * click. Every other event counts as running a pull request's code, so an event added later is held to the rules below
 * until it is reviewed: pull_request runs the pull request's merge ref, and merge_group a fork's commits in the base
 * repository.
 */
const MAIN_ONLY_EVENTS: ReadonlySet<string> = new Set(['push', 'schedule', 'workflow_dispatch']);
/**
 * The events that run main's copy of a workflow on an outside author's trigger, with secrets and a write token in
 * reach: pull_request_target on a pull request, workflow_run on the end of a run a pull request started. Each is held
 * to its own rules below (security's T6176 S1-S3), which keep it from checking out or running the pull request's code,
 * so it counts as no pull request run.
 */
const MAIN_COPY_EVENTS: ReadonlySet<string> = new Set(['pull_request_target', 'workflow_run']);
const runsPullRequestCode = (text: string): boolean =>
  triggersOf(text)?.some((name) => !MAIN_ONLY_EVENTS.has(name) && !MAIN_COPY_EVENTS.has(name)) ?? true;

/**
 * The events a workflow may start on, each reviewed. Any other fails, so none is let in by being left off a list:
 * issue_comment runs with secrets and a write token on an outside author's trigger with no rule here to hold it,
 * pull_request_review and its comments run the pull request's code like pull_request, and workflow_call runs a file
 * under its caller's event, out of reach of the trigger reader.
 */
const REVIEWED_EVENTS: ReadonlySet<string> = new Set([...MAIN_ONLY_EVENTS, ...MAIN_COPY_EVENTS, 'pull_request', 'merge_group']);

/** The events a workflow starts on that are not reviewed, or one line saying its triggers cannot be read. */
function unreviewedEvents(text: string): readonly string[] {
  const triggers = triggersOf(text);
  return triggers === undefined ? ['triggers that cannot be read'] : triggers.filter((name) => !REVIEWED_EVENTS.has(name));
}

/**
 * GitHub-hosted runner labels, allowed by name: a self-hosted runner takes any custom label, so refusing the word
 * `self-hosted` would miss one routed by its own label.
 */
const HOSTED = /^(?:ubuntu-(?:latest|\d{2}\.\d{2}(?:-arm)?)|windows-(?:latest|\d{4}|11-arm)|macos-(?:latest|\d{2}(?:-(?:large|xlarge|intel))?))$/;

/** Where the job holding line `at` starts and ends: from its two-space id to the next line at that indent or less. */
function jobRange(lines: readonly string[], at: number): { readonly start: number; readonly end: number } {
  const opens = (line: string): boolean => line.trim() !== '' && indentOf(line) <= 2;
  let start = at;
  while (start > 0 && !opens(lines[start] ?? '')) start -= 1;
  let end = at + 1;
  while (end < lines.length && !opens(lines[end] ?? '')) end += 1;
  return { start, end };
}

/** The lines of the job holding line `at`. */
function jobAround(lines: readonly string[], at: number): readonly string[] {
  const { start, end } = jobRange(lines, at);
  return lines.slice(start, end);
}

/**
 * The job outputs a matrix may take its runners from, each reviewed by security (T4656), as `<job>.<output>` to the
 * line that job must run: ci.yml's test matrix takes `systems` from its change kind job, which runs the base commit's
 * classifier, never the change's own (T4617), so the list is TEST_SYSTEMS or a part of it.
 */
const REVIEWED_RUNNER_OUTPUTS: ReadonlyMap<string, string> = new Map([
  ['changes.systems', 'node "$RUNNER_TEMP/base/tools/ci/change-kind-cli.ts" --github'],
]);

/** The labels of a JSON list of strings, or undefined for any other value. */
function stringList(json: string): readonly string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string') ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The runner labels a reviewed job output can hold: TEST_SYSTEMS, from the reviewed classifier, and each literal list
 * the producing job writes as `<output>=` itself. An output with no review, a producer that is not one job or does not
 * run the reviewed classifier, and a write of anything but a literal list come back as faults the label check reports.
 */
function outputLabels(value: string, job: string, output: string, lines: readonly WorkflowLine[]): readonly string[] {
  const classifier = REVIEWED_RUNNER_OUTPUTS.get(`${job}.${output}`);
  if (classifier === undefined) return [`${value} from an unreviewed job output`];
  const kept = lines.map((line) => line.kept);
  // A job's id reads in any case, as a context's key does, so a second id in another case is no single producer.
  const ids = kept.flatMap((line, at) => (line.toLowerCase() === `  ${job.toLowerCase()}:` ? [at] : []));
  const [id] = ids;
  if (ids.length !== 1 || id === undefined) return [`${value} with no single ${job} job`];
  const { start, end } = jobRange(kept, id);
  const producer = lines.slice(start, end).map((line) => line.source);
  if (!producer.some((line) => line.trim() === classifier)) return [`${value} with ${job} not running the reviewed classifier`];
  return [
    ...TEST_SYSTEMS,
    ...producer
      .filter((line) => line.includes(`${output}=`))
      .flatMap((line) => stringList(/'(\[[^']*\])'/.exec(line)?.[1] ?? '') ?? [`${value} with ${output} written unread`]),
  ];
}

/** The deeper lines under the first of `lines` that `opener` matches, or undefined when none does. */
function blockUnder(lines: readonly string[], opener: RegExp): readonly string[] | undefined {
  const start = lines.findIndex((line) => opener.test(line));
  if (start === -1) return undefined;
  const indent = indentOf(lines[start] ?? '');
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue;
    if (indentOf(line) <= indent) break;
    block.push(line);
  }
  return block;
}

/**
 * The runner labels one `runs-on:` value asks for. `${{ matrix.<key> }}` is read through the `<key>: [..]` list of
 * the job's own `strategy:` `matrix:`, and nowhere else in the job, or through a reviewed job output it reads by
 * `fromJSON(needs.<job>.outputs.<output>)`; any other expression, a matrix `include:` (which can add a label), a matrix
 * with no such list, the block form and `group:` come back as they are, so the label check reports them.
 */
function labelsOf(value: string, job: readonly string[], lines: readonly WorkflowLine[]): readonly string[] {
  if (value === '') return ['runs-on in the block form'];
  const matrixKey = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(value)?.[1];
  if (matrixKey !== undefined) {
    const matrix = blockUnder(blockUnder(job, /^ {4}strategy:$/i) ?? [], /^ {6}matrix:$/i) ?? [];
    if (matrix.some((line) => /^ {8}include:/i.test(line))) return [`${value} with a matrix include`];
    // A context's key reads in any case, so `OS:` and `os:` both answer matrix.os: more than one such key is unread.
    const values = matrix.flatMap((line) => new RegExp(`^ {8}${matrixKey}:(.*)$`, 'i').exec(line)?.[1] ?? []);
    const only = values.length === 1 ? values[0] : undefined;
    const fromOutput = /^\s*\$\{\{\s*fromJSON\(needs\.([\w-]+)\.outputs\.([\w-]+)\)\s*\}\}$/.exec(only ?? '');
    if (fromOutput?.[1] !== undefined && fromOutput[2] !== undefined) return outputLabels(value, fromOutput[1], fromOutput[2], lines);
    const flow = /^\s*\[(.*)\]$/.exec(only ?? '')?.[1];
    return flow === undefined ? [`${value} with no [..] list`] : listOf(flow);
  }
  const flow = /^\[(.*)\]$/.exec(value)?.[1];
  return flow === undefined ? [unquoted(value)] : listOf(flow);
}

/** Each job's runner label in a workflow that is not a GitHub-hosted one, as `<job line>: <label>`. */
function unhostedRunners(text: string): readonly string[] {
  const read = readLines(text);
  const lines = read.map(({ kept }) => kept);
  return lines.flatMap((line, at) => {
    const value = /^\s+runs-on:(.*)$/i.exec(line)?.[1];
    if (value === undefined) return [];
    const job = jobAround(lines, at);
    return labelsOf(value.trim(), job, read)
      .filter((label) => !HOSTED.test(label))
      .map((label) => `${(job[0] ?? '').trim()} ${label}`);
  });
}

/** The job-level `uses:` lines (job keys sit at 4 once the shape rule passed): a reusable workflow, which runs unread. */
const reusableWorkflowCalls = (text: string): readonly string[] =>
  structuralLines(text).filter((line) => /^ {4}uses:/i.test(line)).map((line) => line.trim());

/**
 * The actions a pull request workflow may run, by owner/repo/path, each reviewed to write no Actions cache unasked:
 * cacheFaults holds a cache only where cacheWrites can see one (setup-node's own caching is read apart), so an action
 * that caches with no input to name would pass unheld. Any other one, a local `./` action or a `docker://` image
 * included, fails: actions/setup-go, gradle/actions/setup-gradle and astral-sh/setup-uv cache by default, with no input
 * to name.
 */
const PULL_REQUEST_ACTIONS: ReadonlySet<string> = new Set([
  'actions/checkout',
  'actions/setup-node',
  'actions/dependency-review-action',
  'github/codeql-action/init',
  'github/codeql-action/analyze',
]);

/** The `uses:` lines of a workflow whose action is not on the reviewed list. */
const unlistedActions = (text: string): readonly string[] =>
  structuralLines(text).flatMap((line) => {
    const value = /^\s*(?:- )?uses:(.*)$/i.exec(line)?.[1];
    if (value === undefined) return [];
    const [action = ''] = unquoted(value).split('@');
    return PULL_REQUEST_ACTIONS.has(action) ? [] : [line.trim()];
  });

/**
 * The lines that write an Actions cache, each held by cacheFaults: a caching action (actions/cache and its save and
 * restore parts, or any other whose path names a cache) or a key naming a cache or caching, as an input or an env key:
 * setup-node's `cache:`, codeql init's `dependency-caching:` and its `CODEQL_ACTION_DEPENDENCY_CACHING`.
 * `package-manager-cache: false`, which turns setup-node's own caching off, is the one cache key let through.
 */
const cacheWrites = (text: string): readonly string[] =>
  structuralLines(text)
    .filter(
      (line) =>
        /\buses:\s*['"]?[\w.-]+\/[\w./-]*cach/i.test(line) ||
        (/^\s*(?:-\s*)?[\w-]*cach[\w-]*:/i.test(line) && !/^\s*package-manager-cache:\s*false$/.test(line)),
    )
    .map((line) => line.trim());

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether a package.json names its package manager (`packageManager`, or `devEngines.packageManager`), on which
 * setup-node v5 caches npm by itself with no `cache:` input. A manifest that is not an object counts as naming one.
 */
function namesPackageManager(manifest: unknown): boolean {
  if (!isRecord(manifest)) return true;
  const engines = manifest['devEngines'];
  return manifest['packageManager'] !== undefined || (isRecord(engines) && engines['packageManager'] !== undefined);
}

/** The setup-node steps that leave its own caching on (no `package-manager-cache: false` in the step). */
const setupNodeCaching = (text: string): readonly string[] =>
  structuralLines(text)
    .join('\n')
    .split(/^(?=\s*-\s)/m)
    .filter((step) => /\buses:\s*actions\/setup-node@/i.test(step) && !/^\s*package-manager-cache:\s*false$/m.test(step))
    .map((step) => step.trim().split('\n')[0] ?? '');

/** Whether a workflow starts on `event`; one whose triggers cannot be read counts as starting on every event. */
const startsOn = (text: string, event: string): boolean => triggersOf(text)?.includes(event) ?? true;

/** A key whose value runs as code: a step's `run:`, and an action's `script:` input (actions/github-script). */
const CODE_KEY = /^\s*(?:- )?(?:run|script):/i;

/**
 * The text of each `run:` step or `script:` input as `<line>: <text>`, its inline value or each line of its block
 * scalar, read as written (a `#` in a script is text, not a comment).
 */
function runTexts(text: string): readonly string[] {
  const texts: string[] = [];
  let inRun = false;
  for (const [at, { source, kept, body }] of readLines(text).entries()) {
    if (body) {
      if (inRun && source.trim() !== '') texts.push(`${at + 1}: ${source.trim()}`);
      continue;
    }
    inRun = CODE_KEY.test(kept);
    if (inRun && !BLOCK_SCALAR.test(scalarOf(kept))) texts.push(`${at + 1}: ${source.replace(CODE_KEY, '').trim()}`);
  }
  return texts;
}

/** A line naming a secret: its number (from 0) and its text. */
interface SecretLine {
  readonly at: number;
  readonly text: string;
}

/**
 * The lines naming a secret, over every line's text, a block scalar's included: GitHub fills in a `${{ secrets.X }}`
 * before a script runs, so a `#` in a script hides none. A YAML comment, which GitHub never reads, is cut.
 */
const secretLines = (text: string): readonly SecretLine[] =>
  readLines(text).flatMap(({ source, kept, body }, at) => {
    const line = (body ? source : kept).trim();
    return /\bsecrets\b/.test(line) ? [{ at, text: line }] : [];
  });

/** The run lines holding an expression: a value goes in by env alone, so no event text is spliced into a script. */
const runExpressions = (text: string): readonly string[] => runTexts(text).filter((line) => line.includes('${{'));

/** Each list item of a workflow with its deeper lines (a step with its `with:` and `env:`), comments cut. */
function itemsOf(text: string): readonly (readonly string[])[] {
  const items: string[][] = [];
  let open: { readonly indent: number; readonly lines: string[] } | undefined;
  for (const line of structuralLines(text)) {
    if (line.trim() === '') continue;
    if (open !== undefined && indentOf(line) > open.indent) {
      open.lines.push(line);
      continue;
    }
    const dash = /^(\s*)- /.exec(line)?.[1];
    open = dash === undefined ? undefined : { indent: dash.length, lines: [line] };
    if (open !== undefined) items.push(open.lines);
  }
  return items;
}

/** The owner/repo/path a step's `uses:` names, lower-cased, or '' for a step that names none. */
const actionOf = (step: readonly string[]): string =>
  (step.map((line) => /^\s*(?:- )?uses:\s*['"]?([^@'"\s]+)/i.exec(line)?.[1]).find((action) => action !== undefined) ?? '').toLowerCase();

/** The value of a step's `<key>:` input lines, for each key `keys` matches. */
const inputsOf = (step: readonly string[], keys: RegExp): readonly string[] =>
  step.flatMap((line) => {
    const parts = /^\s*([\w-]+):(.*)$/.exec(line);
    return parts?.[1] !== undefined && keys.test(parts[1]) ? [`${parts[1]}:${parts[2] ?? ''}`] : [];
  });

/** A permission entry that grants a write: `<scope>: write` or `write-all`. */
const grantsWrite = (entry: string): boolean => /^[\w-]+:\s*write$/.test(entry) || /(?:^|:\s*)write-all$/.test(entry);
/** A permission entry that grants no write: `{}`, `read-all` or `<scope>: read|none`. */
const readOnly = (entry: string): boolean => entry === '{}' || entry === 'read-all' || /^[\w-]+:\s*(?:read|none)$/.test(entry);

/** The entries of the `permissions:` key `opener` matches in `lines`: its inline value, or its block's lines. */
function permissionsUnder(lines: readonly string[], opener: RegExp): readonly string[] | undefined {
  const line = lines.find((candidate) => opener.test(candidate));
  if (line === undefined) return undefined;
  const inline = line.replace(/^\s*permissions:/i, '').trim();
  if (inline !== '') return [inline];
  return (blockUnder(lines, opener) ?? []).map((entry) => entry.trim());
}

/** A workflow's top-level permissions, or undefined with none (the repository's default token, which may write). */
const topPermissions = (text: string): readonly string[] | undefined => permissionsUnder(structuralLines(text), /^permissions:/i);

/** One job of a workflow, its id lower-cased as GitHub reads a context's key. */
interface Job {
  readonly id: string;
  /** Where the job's lines start and end in the workflow (from 0, the end past its last line). */
  readonly start: number;
  readonly end: number;
  /** The job's lines, comments cut and a block scalar's text ''. */
  readonly lines: readonly string[];
  /** Its `if:` as written, a block scalar's lines joined; '' for none, undefined for one this spec cannot read. */
  readonly condition: string | undefined;
  /** The ids its `needs:` names, lower-cased. */
  readonly needs: readonly string[];
}

/** A block scalar header that strips the final line break (`>-`, `|-`), so the text holds no line break past it. */
const STRIP_HEADER = /^[|>]-$/;

/**
 * A job's `if:`, inline or a block scalar's lines joined by a space, from its lines as read. A block with any header
 * but a strip one keeps its final line break, which GitHub reads as text beside a `${{ }}` (a string, always true), so
 * it comes back undefined: unread.
 */
function conditionOf(lines: readonly WorkflowLine[]): string | undefined {
  const at = lines.findIndex(({ kept }) => /^ {4}if:/i.test(kept));
  const head = lines[at];
  if (head === undefined) return '';
  const value = head.kept.replace(/^ {4}if:/i, '').trim();
  if (!BLOCK_SCALAR.test(value)) return value;
  if (!STRIP_HEADER.test(value)) return undefined;
  const text: string[] = [];
  for (const { source, body } of lines.slice(at + 1)) {
    if (!body) break;
    text.push(source.trim());
  }
  return text.join(' ').trim();
}

/** The ids a job's `needs:` names: a word, a flow list or a block list. */
function needsOf(lines: readonly string[]): readonly string[] {
  const line = lines.find((candidate) => /^ {4}needs:/i.test(candidate));
  if (line === undefined) return [];
  const inline = line.replace(/^ {4}needs:/i, '').trim();
  const flow = /^\[(.*)\]$/.exec(inline)?.[1];
  const names =
    inline === ''
      ? (blockUnder(lines, /^ {4}needs:$/i) ?? []).map((item) => unquoted(item.replace(/^\s*- /, '')))
      : flow === undefined
        ? [unquoted(inline)]
        : listOf(flow);
  return names.map((name) => name.toLowerCase());
}

/** The jobs of a workflow, read from its two-space ids under `jobs:` (the shape rule puts every job key at 4). */
function jobsOf(text: string): readonly Job[] {
  const read = readLines(text);
  const kept = read.map(({ kept: line }) => line);
  const start = kept.indexOf('jobs:');
  if (start === -1) return [];
  const jobs: Job[] = [];
  for (let at = start + 1; at < kept.length; at += 1) {
    const line = kept[at] ?? '';
    if (line.trim() !== '' && indentOf(line) === 0) break;
    const id = /^ {2}([A-Za-z_][\w-]*):$/.exec(line)?.[1];
    if (id === undefined) continue;
    const { end } = jobRange(kept, at);
    const lines = kept.slice(at, end);
    jobs.push({ id: id.toLowerCase(), start: at, end, lines, condition: conditionOf(read.slice(at, end)), needs: needsOf(lines) });
  }
  return jobs;
}

/** Whether a condition holds, cannot hold, or depends on what this spec does not read (undefined). */
type Truth = boolean | undefined;

/** One operand of a condition: its text (a context path or a literal; '' for anything else) and its truth. */
interface Operand {
  readonly text: string;
  readonly truth: Truth;
}

const UNKNOWN: Operand = { text: '', truth: undefined };

/** The tokens of a GitHub expression, or undefined at a character outside its grammar. */
function tokensOf(expression: string): readonly string[] | undefined {
  const token = /\s*('(?:[^']|'')*'|&&|\|\||==|!=|<=|>=|[()!<>,]|[A-Za-z_][\w.\-[\]*]*|\d+(?:\.\d+)?)/y;
  const tokens: string[] = [];
  while (expression.slice(token.lastIndex).trim() !== '') {
    const match = token.exec(expression);
    if (match?.[1] === undefined) return undefined;
    tokens.push(match[1]);
  }
  return tokens;
}

/**
 * The value a context path holds on a workflow_run that a fork's pull request started, lower-cased as GitHub compares
 * strings, or undefined when it may hold anything: a dispatch input is empty, and a job that never runs on such a run
 * was skipped, its outputs empty.
 */
function valueOnForkRun(path: string, gated: ReadonlySet<string>): string | undefined {
  const name = path.toLowerCase();
  if (name === 'github.event_name') return 'workflow_run';
  if (/^(?:github\.event\.)?inputs\./.test(name)) return '';
  const need = /^needs\.([\w-]+)\.(result|outputs\.[\w-]+)$/.exec(name);
  if (need?.[1] !== undefined && gated.has(need[1])) return need[2] === 'result' ? 'skipped' : '';
  return undefined;
}

/** A string literal's text, its `''` read as `'`, lower-cased; undefined for anything but a string literal. */
const literalOf = (text: string): string | undefined => /^'((?:[^']|'')*)'$/.exec(text)?.[1]?.replace(/''/g, "'").toLowerCase();

/**
 * Whether `name == other` holds on a fork's workflow_run: a fork cannot set the triggering run's head repository to
 * this one (security's T6176), and the paths valueOnForkRun reads compare to a literal.
 */
function equalOnForkRun(name: string, other: string, gated: ReadonlySet<string>): Truth {
  if (name.toLowerCase() === 'github.event.workflow_run.head_repository.full_name') {
    return other.toLowerCase() === 'github.repository' ? false : undefined;
  }
  const literal = literalOf(other);
  const value = valueOnForkRun(name, gated);
  return literal === undefined || value === undefined ? undefined : value === literal;
}

/** The truth of an operand read on its own, as GitHub casts a value to a boolean. */
function truthOf(text: string, gated: ReadonlySet<string>): Truth {
  const literal = literalOf(text);
  if (literal !== undefined) return literal !== '';
  if (/^\d/.test(text)) return Number(text) !== 0;
  if (text === 'true' || text === 'false' || text === 'null') return text === 'true';
  const value = valueOnForkRun(text, gated);
  return value === undefined ? undefined : value !== '';
}

const both = (left: Truth, right: Truth): Truth =>
  left === false || right === false ? false : left === true && right === true ? true : undefined;
const either = (left: Truth, right: Truth): Truth =>
  left === true || right === true ? true : left === false && right === false ? false : undefined;

/**
 * Whether a job's `if:` holds on a workflow_run a fork's pull request started, read with &&, ||, !, parentheses and
 * ==/!= over the paths valueOnForkRun and equalOnForkRun know; any other part is undefined, and so is a condition
 * outside that grammar or with text beside its `${{ }}` (which GitHub reads as a string, always true).
 */
function forkRunTruth(condition: string, gated: ReadonlySet<string>): Truth {
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(condition.trim())?.[1] ?? condition;
  if (wrapped.includes('${{') || wrapped.includes('}}')) return undefined;
  const tokens = tokensOf(wrapped);
  if (tokens === undefined || tokens.length === 0) return undefined;
  let at = 0;
  let failed = false;
  const peek = (): string | undefined => tokens[at];
  const expect = (token: string): void => {
    if (peek() === token) at += 1;
    else failed = true;
  };
  const primary = (): Operand => {
    const token = peek();
    if (token === undefined) {
      failed = true;
      return UNKNOWN;
    }
    at += 1;
    if (token === '(') {
      const inner = or();
      expect(')');
      return { text: '', truth: inner.truth };
    }
    if (token === '!') {
      const operand = primary();
      return { text: '', truth: operand.truth === undefined ? undefined : !operand.truth };
    }
    if (/^[A-Za-z_]/.test(token) && peek() === '(') {
      at += 1;
      if (peek() !== ')') {
        or();
        while (peek() === ',') {
          at += 1;
          or();
        }
      }
      expect(')');
      return UNKNOWN;
    }
    if (/^['\w]/.test(token)) return { text: token, truth: truthOf(token, gated) };
    failed = true;
    return UNKNOWN;
  };
  const comparison = (): Operand => {
    const left = primary();
    const op = peek();
    if (op !== '==' && op !== '!=' && op !== '<' && op !== '>' && op !== '<=' && op !== '>=') return left;
    at += 1;
    const right = primary();
    if ((op !== '==' && op !== '!=') || left.text === '' || right.text === '') return UNKNOWN;
    const equal = equalOnForkRun(left.text, right.text, gated) ?? equalOnForkRun(right.text, left.text, gated);
    return { text: '', truth: equal === undefined ? undefined : equal === (op === '==') };
  };
  const and = (): Operand => {
    let truth = comparison().truth;
    while (peek() === '&&') {
      at += 1;
      truth = both(truth, comparison().truth);
    }
    return { text: '', truth };
  };
  const or = (): Operand => {
    let truth = and().truth;
    while (peek() === '||') {
      at += 1;
      truth = either(truth, and().truth);
    }
    return { text: '', truth };
  };
  const result = or();
  return failed || at !== tokens.length ? undefined : result.truth;
}

/** A status function, which runs a job whose needed jobs were skipped. */
const STATUS_CHECK = /\b(?:always|failure|cancelled)\s*\(/i;

/**
 * The jobs that never run on a workflow_run a fork's pull request started (S3): a job whose `if:` cannot hold on one,
 * or one that needs such a job and calls no status function, so GitHub skips it with that job. A condition this spec
 * cannot read gates nothing, and counts as one that may call a status function.
 */
function forkGatedJobs(jobs: readonly Job[]): ReadonlySet<string> {
  const gated = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const job of jobs) {
      if (gated.has(job.id) || job.condition === undefined) continue;
      const skippedWithNeed = !STATUS_CHECK.test(job.condition) && job.needs.some((need) => gated.has(need));
      if (skippedWithNeed || (job.condition !== '' && forkRunTruth(job.condition, gated) === false)) {
        gated.add(job.id);
        grew = true;
      }
    }
  }
  return gated;
}

/**
 * What a job holds that a fork must never reach: a secret (named in the job, or outside every job, as a top-level
 * `env:` every job inherits), an environment, a write permission (its own or the top's).
 */
function powersOf(job: Job, top: readonly string[] | undefined, secrets: readonly SecretLine[], jobs: readonly Job[]): readonly string[] {
  const own = permissionsUnder(job.lines, /^ {4}permissions:/i);
  const writes = own === undefined ? top === undefined || top.some(grantsWrite) : own.some(grantsWrite);
  const within = (line: SecretLine, holder: Job): boolean => line.at >= holder.start && line.at < holder.end;
  const holds = secrets.some((line) => within(line, job) || !jobs.some((other) => within(line, other)));
  return [
    ...(holds ? ['a secret'] : []),
    ...(job.lines.some((line) => /^ {4}environment:/i.test(line)) ? ['an environment'] : []),
    ...(writes ? ['a write permission'] : []),
  ];
}

/**
 * S1: a pull_request_target workflow runs main's copy with a token that may write, on a pull request anyone opens, so
 * it runs no action at all (no checkout of the pull request, no third-party code), names no secret, splices no
 * expression into a run line, reads only by default, and its jobs write only contents and pull requests. It also names,
 * in a top-level `# Actions policy: "<name>"` comment, the repository's Actions policy that allows it: since 2026-12-02
 * GitHub starts no pull_request_target run in a public repository without one, and each run ends startup_failure
 * (T6448), so a new such workflow says which policy the maintainer must add for it.
 */
function pullRequestTargetFaults(text: string): readonly string[] {
  if (!startsOn(text, 'pull_request_target')) return [];
  const lines = structuralLines(text);
  const top = topPermissions(text);
  return [
    ...(/^# Actions policy: "[^"\n]+"/m.test(text) ? [] : ['no Actions policy named']),
    ...lines.filter((line) => /^\s*(?:- )?uses:/i.test(line)).map((line) => `an action: ${line.trim()}`),
    ...secretLines(text).map((line) => `a secret: ${line.text}`),
    ...runExpressions(text).map((line) => `an expression in a run line: ${line}`),
    ...(top === undefined ? ['no top-level permissions'] : top.filter((entry) => !readOnly(entry)).map((entry) => `top-level ${entry}`)),
    ...jobsOf(text).flatMap((job) =>
      (permissionsUnder(job.lines, /^ {4}permissions:/i) ?? [])
        .filter((entry) => grantsWrite(entry) && !/^(?:contents|pull-requests):\s*write$/.test(entry))
        .map((entry) => `${job.id}: ${entry}`),
    ),
  ];
}

/**
 * S2 and S3: a workflow_run workflow runs main's copy after a run a fork's pull request may have started, so it checks
 * out nothing the event names, downloads no other run's artifacts, splices no expression into a run line, and each job
 * holding a secret, an environment or a write permission never runs on a fork's run (forkGatedJobs). A checkout of a
 * ref or repository read through an expression (`${{ needs.x.outputs.sha }}`), which may carry the event's, sits only
 * in a job that never runs on a fork's run.
 */
function workflowRunFaults(text: string): readonly string[] {
  if (!startsOn(text, 'workflow_run')) return [];
  const steps = itemsOf(text);
  const jobs = jobsOf(text);
  const gated = forkGatedJobs(jobs);
  const top = topPermissions(text);
  const secrets = secretLines(text);
  const checkoutInputs = (step: readonly string[]): readonly string[] =>
    actionOf(step) === 'actions/checkout' ? inputsOf(step, /^(?:ref|repository)$/i) : [];
  const namesEvent = (input: string): boolean => /github\.(?:event|head_ref)/i.test(input);
  return [
    ...steps
      .flatMap(checkoutInputs)
      .filter(namesEvent)
      .map((input) => `a checkout of the event's ${input.trim()}`),
    ...jobs
      .filter((job) => !gated.has(job.id))
      .flatMap((job) =>
        itemsOf(job.lines.join('\n'))
          .flatMap(checkoutInputs)
          .filter((input) => input.includes('${{') && !namesEvent(input))
          .map((input) => `${job.id}: a checkout of an expression's ${input.trim()} on a fork's run`),
      ),
    ...steps
      .filter((step) => actionOf(step) === 'actions/download-artifact')
      .flatMap((step) => inputsOf(step, /^(?:run-id|github-token)$/i))
      .map((input) => `another run's artifacts: ${input.trim()}`),
    ...runExpressions(text).map((line) => `an expression in a run line: ${line}`),
    ...jobs.flatMap((job) => {
      const powers = gated.has(job.id) ? [] : powersOf(job, top, secrets, jobs);
      return powers.length === 0 ? [] : [`${job.id}: ${powers.join(', ')} on a fork's run`];
    }),
  ];
}

/**
 * The events a workflow that writes an Actions cache may start on. A cache is scoped to the ref its run wrote it on: a
 * pull request's or merge group's run writes under its own ref, which a run of main never restores, and a push or a
 * dispatch runs main's own code. A schedule or a main-copy event (pull_request_target, workflow_run) writes under main.
 */
const CACHE_EVENTS: ReadonlySet<string> = new Set(['push', 'pull_request', 'merge_group', 'workflow_dispatch']);
/** A cache path naming installed packages or a build output, which a later run would run as it was restored. */
const BUILT_PATH = /(?:^|[\s/'"])(?:node_modules|dist|build)(?:$|[\s/'"*])/;

/** The paths a cache action's step names: its `path:` value and each deeper line under it, a list item's `- ` cut. */
function cachePaths(step: readonly string[]): readonly string[] {
  const at = step.findIndex((line) => /^\s*path:/i.test(line));
  const head = step[at];
  if (head === undefined) return [];
  const deeper = step.slice(at + 1);
  const end = deeper.findIndex((line) => indentOf(line) <= indentOf(head));
  return [head, ...(end === -1 ? deeper : deeper.slice(0, end))]
    .map((line) => line.replace(/^\s*path:/i, '').trim().replace(/^- /, ''))
    .filter((path) => path !== '');
}

/**
 * S4: what keeps a workflow that writes an Actions cache (cacheWrites, and setup-node's own caching when package.json
 * names a package manager) from leaving one a run with a secret or a write would restore: it starts only on
 * CACHE_EVENTS, is no release workflow, names no secret, writes nothing but code scanning's findings, and caches no
 * installed packages or build output.
 */
function cacheFaults(name: string, text: string, namesManager: boolean): readonly string[] {
  const caches = [...cacheWrites(text), ...(namesManager ? setupNodeCaching(text) : [])];
  if (caches.length === 0) return [];
  const triggers = triggersOf(text);
  const top = topPermissions(text);
  const writes = (entries: readonly string[]): readonly string[] =>
    entries.filter((entry) => grantsWrite(entry) && !/^security-events:\s*write$/.test(entry));
  return [
    ...(triggers === undefined ? ['triggers that cannot be read'] : triggers.filter((event) => !CACHE_EVENTS.has(event)).map((event) => `a cache on ${event}`)),
    ...(/^release/i.test(name) ? ['a cache in a release workflow'] : []),
    ...secretLines(text).map((line) => `a secret: ${line.text}`),
    ...(top === undefined ? ['no top-level permissions'] : writes(top).map((entry) => `top-level ${entry}`)),
    ...jobsOf(text).flatMap((job) => writes(permissionsUnder(job.lines, /^ {4}permissions:/i) ?? []).map((entry) => `${job.id}: ${entry}`)),
    ...itemsOf(text)
      .filter((step) => actionOf(step).includes('cach'))
      .flatMap(cachePaths)
      .filter((path) => BUILT_PATH.test(path))
      .map((path) => `a cache of ${path}`),
  ];
}

/** A 40-hex commit for the fixtures below. */
const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('every workflow', () => {
  it('is there to read', () => {
    assert.ok(workflows.has('ci.yml') && workflows.has('codeql.yml'), [...workflows.keys()].join(', '));
  });

  it('is written in the one YAML shape the checks read, so no other form carries a key past them', () => {
    for (const [name, text] of workflows) {
      assert.deepEqual(shapeFaults(text), [], `${name}: ${REVIEWED}`);
    }
    const ok = [
      'on:',
      '  push:',
      '    branches: [main]',
      '  schedule:',
      "    - cron: '23 4 * * 1'",
      'jobs:',
      '  a:',
      '    if: ${{ github.event_name == \'push\' }}',
      '    runs-on: ubuntu-latest # a comment',
      '    steps:',
      '      - run: |',
      '          echo "a: {b}" # all text',
      '',
      '          "uses": x',
      '      - uses: actions/checkout@0123 # v5.0.0',
      '        with:',
      '          config: >-',
      '            x',
      '        env:',
      '          GH_TOKEN: ${{ github.token }}',
      '          NAME: "plain"',
      "          NOTE: 'it''s'",
    ].join('\r\n');
    assert.deepEqual(shapeFaults(ok), []);
    const risky: readonly (readonly [string, string])[] = [
      ['jobs:\n  a:\n    "runs-on": self-hosted\n', 'not a plain key'],
      ["jobs:\n  a:\n    'uses': ./.github/workflows/x.yml\n", 'not a plain key'],
      ['jobs:\n  a: {runs-on: self-hosted}\n', 'a flow map'],
      ['on:\n  "workflow\\x5frun":\n', 'a backslash'],
      ['jobs:\n  a:\n    name: "a\\u0023"\n', 'a backslash'],
      ["on: [push, 'a #b']\n", 'a quote before'],
      ['jobs:\n    a:\n        uses: x\n', 'an indent past 2'],
      ['jobs:\n  a:\n   runs-on: self-hosted\n', 'not a plain key'],
      ['jobs:\n  a:\n\truns-on: self-hosted\n', 'outside printable ASCII'],
      ['jobs:\n  a:\n    runs-on: x\rruns-on: self-hosted\n', 'outside printable ASCII'],
      ['jobs:\n  a:\n    runs-on: x\u2028    runs-on: self-hosted\n', 'outside printable ASCII'],
      ['jobs:\n  a:\n    runs-on: *runner\n', 'an anchor, alias'],
      ['jobs:\n  a:\n    runs-on: !!str self-hosted\n', 'an anchor, alias'],
      ['jobs:\n  a: &job\n', 'an anchor, alias'],
      ['jobs:\n  <<: *jobs\n', 'not a plain key'],
      ['---\non: push\n', 'not a plain key'],
      ['on: |\n  workflow_run\n', 'a block scalar outside'],
      ['jobs:\n  a:\n    runs-on: "self-hosted\n      x"\n', 'a double-quoted value'],
      ["jobs:\n  a:\n    runs-on: 'self-hosted\n", 'a single-quoted value'],
      ['jobs:\n  a:\n    runs-on: [ubuntu-latest,\n      self-hosted]\n', 'a flow list'],
      ['jobs:\n  a:\n    name: a: b\n', 'a `: ` inside'],
      ['jobs:\n  a:\n    ? runs-on\n', 'not a plain key'],
      ['jobs:\n  a:\n    runs-on: [ubuntu-latest, {label: self-hosted}]\n', 'a flow list'],
      ['jobs:\n  a:\n    steps:\n      - {uses: evil/action@v1}\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        include:\n          - { os: self-hosted }\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        exclude:\n          - { os: { nested: x } }\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        exclude:\n          - { os: *runner }\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        exclude:\n          - { os: x, "uses": y }\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        exclude:\n        - { os: x }\n', 'a flow map'],
      ['jobs:\n  a:\n    strategy:\n      matrix:\n        exclude: { os: x }\n', 'a flow map'],
      ['permissions: { contents: write }\n', 'a flow map'],
      ['permissions: {}x\n', 'a flow map'],
      ['jobs:\n  a:\n    runs-on: >-\n      self-hosted\n', 'a block scalar outside'],
    ];
    for (const [text, why] of risky) {
      const faults = shapeFaults(text);
      assert.ok(faults.some((fault) => fault.includes(why)), `${JSON.stringify(text)}: ${faults.join(' | ')}`);
    }
  });

  it("reads `{` past a plain value's start as text, and a flat flow map only as an item of a matrix's exclude:", () => {
    const ok = [
      'permissions: {}',
      'jobs:',
      '  a:',
      '    if: >-',
      '      github.event.workflow_run.conclusion == success',
      '      && github.event.workflow_run.head_repository.full_name == github.repository',
      '    runs-on: ubuntu-latest',
      '    strategy:',
      '      matrix:',
      '        part: [all, checks]',
      '        exclude:',
      "          - { os: ubuntu-latest, part: '1/2' }",
      '          - {os: macos-latest, part: checks}',
      '        node: [22]',
      '    steps:',
      '      - run: node tools/ci/boundaries-cli.ts ${BASE_SHA:+--base "$BASE_SHA"}',
      '        env:',
      '          A: x${Y}z',
    ].join('\n');
    assert.deepEqual(shapeFaults(ok), []);
  });

  it('reads a block scalar as text, never as keys, from its header to the first line not deeper than its key', () => {
    assert.deepEqual(structuralLines('a:\n  run: |\n    x: 1\n\n    y # z\n  b: 2 # c\n'), ['a:', '  run: |', '', '', '', '  b: 2', '']);
    assert.deepEqual(structuralLines('      - run: >-\n          x\n        with: y\n'), ['      - run: >-', '', '        with: y', '']);
  });

  it('starts only on the reviewed events, so an event left off a list is refused, not let through', () => {
    for (const [name, text] of workflows) {
      assert.deepEqual(unreviewedEvents(text), [], `${name}: ${REVIEWED}`);
    }
    assert.deepEqual(unreviewedEvents('on:\n  push:\n  pull_request:\n  merge_group:\n  schedule:\n    - cron: x\n  workflow_dispatch:\n'), []);
    // Main-copy events are reviewed: each is held to its own rules ("a workflow that runs main's copy" below).
    assert.deepEqual(unreviewedEvents('on:\n  workflow_run:\n    workflows: [ci]\n  pull_request_target:\n'), []);
    assert.deepEqual(unreviewedEvents('on: [push, workflow_call]\n'), ['workflow_call']);
    assert.deepEqual(unreviewedEvents('on:\n  pull_request_review:\n  pull_request_review_comment:\n  issue_comment:\n'), [
      'pull_request_review',
      'pull_request_review_comment',
      'issue_comment',
    ]);
    assert.deepEqual(unreviewedEvents('on: WORKFLOW_CALL\n'), ['triggers that cannot be read']);
    assert.deepEqual(unreviewedEvents('name: x\n'), ['triggers that cannot be read']);
  });

  it('pins each action to a full commit SHA with its version beside it, so a moved tag cannot change what runs', () => {
    for (const [name, text] of workflows) {
      for (const [line] of text.matchAll(/^.*\buses:.*$/gim)) {
        assert.match(line, /uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${name}: ${line.trim()}`);
      }
    }
  });

  it('gives the token read-only contents by default, none in release-merge.yml, and never runs a fork pull request with secrets', () => {
    for (const [name, text] of workflows) {
      assert.match(text, name === 'release-merge.yml' ? /^permissions: \{\}\n/m : /^permissions:\n {2}contents: read\n/m, name);
      // auto-merge.yml alone runs on pull_request_target, with no secret and no checkout (auto-merge-workflow.test.ts).
      assert.equal(/pull_request_target/i.test(text), name === 'auto-merge.yml', name);
      if (name === 'auto-merge.yml') assert.doesNotMatch(text, /secrets\.|actions\/checkout/, name);
    }
  });

  it('switches auto-merge on only from auto-merge.yml, which leaves the review to a person, and never merges a dependency update by itself', () => {
    for (const [name, text] of workflows) {
      assert.equal(/gh pr merge|--auto\b|enablePullRequestAutoMerge/.test(text), name === 'auto-merge.yml', name);
      assert.doesNotMatch(text, /dependabot\/fetch-metadata|gh pr review|--approve\b|addPullRequestReview/, name);
    }
  });

  it('merges only from release-merge.yml, whose gate passes nothing but a release pull request', () => {
    for (const [name, text] of workflows) {
      assert.equal(text.includes('release-merge-cli.ts merge'), name === 'release-merge.yml', name);
    }
  });

  it('gives a job token pull request writes only in auto-merge.yml, to switch auto-merge on; release.yml writes with the App token', () => {
    for (const [name, text] of workflows) {
      assert.equal(text.match(/pull-requests: write/g)?.length ?? 0, name === 'auto-merge.yml' ? 1 : 0, name);
    }
  });

  it("mints the teamrig-release App's token, which may skip main's review, only in release-merge.yml, to merge the release pull request", () => {
    for (const [name, text] of workflows) {
      assert.equal(text.includes('secrets.RELEASE_APP_KEY'), name === 'release-merge.yml', name);
    }
  });

  it("mints the teamrig-release-pr App's token, on no bypass list, only in release.yml, where release-please writes the release pull request (T5390)", () => {
    for (const [name, text] of workflows) {
      assert.equal(text.includes('secrets.RELEASE_PR_APP_KEY'), name === 'release.yml', name);
    }
  });

  it('writes an Actions cache only on events whose caches no run with a secret or a write restores, and never of built code', () => {
    const namesManager = namesPackageManager(JSON.parse(read('package.json')));
    for (const [name, text] of workflows) {
      assert.deepEqual(cacheFaults(name, text, namesManager), [], `${name}: ${REVIEWED}`);
    }
    const clean = [
      'on:',
      '  push:',
      '    branches: [main]',
      '  pull_request:',
      '  merge_group:',
      '  workflow_dispatch:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      actions: read',
      '      security-events: write',
      '    steps:',
      `      - uses: actions/setup-node@${SHA} # v5.0.0`,
      '        with:',
      '          cache: npm',
      `      - uses: actions/cache@${SHA} # v4.0.0`,
      '        with:',
      '          path: ~/.npm',
      '          key: npm',
    ].join('\n');
    assert.deepEqual(cacheFaults('ci.yml', clean, true), []);
    const risky = [
      'on:',
      '  pull_request:',
      '  schedule:',
      '    - cron: x',
      '  workflow_run:',
      '    workflows: [ci]',
      'permissions: write-all',
      'jobs:',
      '  a:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: write',
      '      security-events: write',
      '    steps:',
      `      - uses: actions/cache@${SHA} # v4.0.0`,
      '        with:',
      '          path:',
      '            - ~/.npm',
      '            - node_modules',
      '          key: npm',
      `      - uses: actions/cache/save@${SHA} # v4.0.0`,
      '        with:',
      '          path: plugins/teamrig/dist',
      '          key: dist',
      '        env:',
      '          T: ${{ secrets.T }}',
    ].join('\n');
    assert.deepEqual(cacheFaults('release-cache.yml', risky, true), [
      'a cache on schedule',
      'a cache on workflow_run',
      'a cache in a release workflow',
      'a secret: T: ${{ secrets.T }}',
      'top-level write-all',
      'a: contents: write',
      'a cache of node_modules',
      'a cache of plugins/teamrig/dist',
    ]);
    const setupNode = `on: schedule\npermissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: actions/setup-node@${SHA} # v5.0.0\n`;
    assert.deepEqual(cacheFaults('x.yml', setupNode, true), ['a cache on schedule'], "setup-node's own caching is a cache");
    assert.deepEqual(cacheFaults('x.yml', setupNode, false), [], 'with no package manager named it caches nothing');
    assert.deepEqual(cacheFaults('release.yml', 'on: schedule\npermissions: write-all\n', true), [], 'no cache, nothing to hold');
    assert.deepEqual(cacheFaults('x.yml', `jobs:\n  a:\n    steps:\n      - uses: actions/cache@${SHA} # v4.0.0\n`, false), [
      'triggers that cannot be read',
      'no top-level permissions',
    ]);
  });
});

describe("a workflow that runs a pull request's code", () => {
  const pullRequestRuns = [...workflows].filter(([, text]) => runsPullRequestCode(text));

  it('is found from its triggers: ci.yml and codeql.yml', () => {
    assert.deepEqual(pullRequestRuns.map(([name]) => name).sort(), ['ci.yml', 'codeql.yml']);
  });

  it('reads the triggers in each form, and counts a workflow whose triggers it cannot read as running one', () => {
    assert.deepEqual(triggersOf('on: pull_request\n'), ['pull_request']);
    assert.deepEqual(triggersOf("on: [push, 'merge_group']\n"), ['push', 'merge_group']);
    assert.deepEqual(triggersOf('"on":\n  - push\n  - pull_request\njobs:\n'), ['push', 'pull_request']);
    assert.deepEqual(
      triggersOf('on:\n  # a comment\n  push:\n    branches: [main]\n\n  pull_request: {}\n  schedule:\n    - cron: x\njobs:\n'),
      ['push', 'pull_request', 'schedule'],
    );
    for (const unreadable of ['name: x\n', 'on: {push: {}}\n', 'on:\njobs:\n', 'on: push\non: pull_request\n', 'on:\n    push:\n  pull_request:\n', 'on: |\n  push\n']) {
      assert.equal(triggersOf(unreadable), undefined, unreadable);
      assert.equal(runsPullRequestCode(unreadable), true, unreadable);
    }
    assert.equal(runsPullRequestCode('on:\n  merge_group:\n'), true);
    for (const event of ['pull_request_review', 'pull_request_review_comment', 'issue_comment']) {
      assert.equal(runsPullRequestCode(`on:\n  push:\n  ${event}:\n`), true, event);
    }
    assert.equal(runsPullRequestCode('on:\n  push:\n  schedule:\n    - cron: x\n  workflow_dispatch:\n'), false);
    assert.equal(runsPullRequestCode('on:\n  workflow_run:\n    workflows: [ci]\n  pull_request_target:\n'), false);
  });

  it('runs every job on a GitHub-hosted runner, named by an allowed label', () => {
    for (const [name, text] of pullRequestRuns) {
      assert.deepEqual(unhostedRunners(text), [], `${name}: ${REVIEWED}`);
    }
    const matrix = '  test:\n    strategy:\n      matrix:\n        os: [ubuntu-latest, windows-2022, macos-15]\n    runs-on: ${{ matrix.os }}\n';
    assert.deepEqual(unhostedRunners(`jobs:\n${matrix}  b:\n    runs-on: [ubuntu-24.04, macos-latest]\n`), []);
    const risky = [
      'jobs:',
      '  a:',
      '    runs-on: self-hosted',
      '  b:',
      '    runs-on: [ubuntu-latest, gpu-box]',
      '  c:',
      '    runs-on: ubuntu-latest-big',
      '  d:',
      '    runs-on:',
      '      group: our-runners',
      '  e:',
      '    runs-on: ${{ inputs.runner }}',
      '  f:',
      '    strategy:',
      '      matrix:',
      '        os: [ubuntu-latest, build-box]',
      '    runs-on: ${{ matrix.os }}',
      '  g:',
      '    strategy:',
      '      matrix:',
      '        os: [ubuntu-latest]',
      '        include:',
      '          - os: build-box',
      '    runs-on: ${{ matrix.os }}',
      '  h:',
      '    runs-on: ${{ matrix.os }}',
      '  i:',
      '    env:',
      '      os: [ubuntu-latest]',
      '    strategy:',
      '      matrix:',
      '        os: ${{ fromJSON(vars.RUNNERS) }}',
      '    runs-on: ${{ matrix.os }}',
      '  j:',
      '    strategy:',
      '      matrix: ${{ fromJSON(vars.MATRIX) }}',
      '    steps:',
      '      - run: |',
      '          os: [ubuntu-latest]',
      '    runs-on: ${{ matrix.os }}',
      '  k:',
      '    RUNS-ON: self-hosted',
      '  l:',
      '    strategy:',
      '      matrix:',
      '        OS: [build-box]',
      '        os: [ubuntu-latest]',
      '    runs-on: ${{ matrix.os }}',
    ].join('\n');
    assert.deepEqual(unhostedRunners(risky), [
      'a: self-hosted',
      'b: gpu-box',
      'c: ubuntu-latest-big',
      'd: runs-on in the block form',
      'e: ${{ inputs.runner }}',
      'f: build-box',
      'g: ${{ matrix.os }} with a matrix include',
      'h: ${{ matrix.os }} with no [..] list',
      'i: ${{ matrix.os }} with no [..] list',
      'j: ${{ matrix.os }} with no [..] list',
      'k: self-hosted',
      'l: ${{ matrix.os }} with no [..] list',
    ]);
  });

  it('reads a matrix from a job output only through a reviewed producer, whose every list is hosted', () => {
    const classifier = '          node "$RUNNER_TEMP/base/tools/ci/change-kind-cli.ts" --github';
    const fallback = (list: string): string => `          printf 'kind=code\\nsystems=%s\\n' '${list}' >> "$GITHUB_OUTPUT"`;
    const workflow = (output: string, producer: readonly string[]): string =>
      [
        'jobs:',
        '  changes:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - id: kind',
        '        run: |',
        ...producer,
        '  test:',
        '    strategy:',
        '      matrix:',
        `        os: \${{ fromJSON(needs.${output}) }}`,
        '    runs-on: ${{ matrix.os }}',
      ].join('\n');
    const hosted = '["ubuntu-latest","windows-latest","macos-latest"]';
    assert.deepEqual(unhostedRunners(workflow('changes.outputs.systems', [classifier, fallback(hosted)])), []);
    assert.deepEqual(unhostedRunners(workflow('changes.outputs.systems', [classifier])), []);
    const cases: ReadonlyArray<readonly [string, string, readonly string[], string]> = [
      ['an unreviewed output', 'changes.outputs.runners', [classifier], 'test: ${{ matrix.os }} from an unreviewed job output'],
      ['an unreviewed job', 'build.outputs.systems', [classifier], 'test: ${{ matrix.os }} from an unreviewed job output'],
      ['no classifier', 'changes.outputs.systems', [fallback(hosted)], 'test: ${{ matrix.os }} with changes not running the reviewed classifier'],
      ["the change's own classifier", 'changes.outputs.systems', ['          node tools/ci/change-kind-cli.ts --github'], 'test: ${{ matrix.os }} with changes not running the reviewed classifier'],
      ['a self-hosted fallback', 'changes.outputs.systems', [classifier, fallback('["ubuntu-latest","build-box"]')], 'test: build-box'],
      ['a write read from a variable', 'changes.outputs.systems', [classifier, '          echo "systems=$RUNNERS" >> "$GITHUB_OUTPUT"'], 'test: ${{ matrix.os }} with systems written unread'],
      ['a write of no list', 'changes.outputs.systems', [classifier, fallback('{"os":"build-box"}')], 'test: ${{ matrix.os }} with systems written unread'],
    ];
    for (const [what, output, producer, fault] of cases) {
      assert.deepEqual(unhostedRunners(workflow(output, producer)), [fault], what);
    }
    const twice = `${workflow('changes.outputs.systems', [classifier])}\n  CHANGES:\n    runs-on: ubuntu-latest\n`;
    assert.deepEqual(unhostedRunners(twice), ['test: ${{ matrix.os }} with no single changes job']);
    assert.deepEqual(TEST_SYSTEMS.filter((label) => !HOSTED.test(label)), [], `change-kind.ts TEST_SYSTEMS: ${REVIEWED}`);
  });

  it('calls no reusable workflow, whose runners and caches this spec cannot read', () => {
    for (const [name, text] of pullRequestRuns) {
      assert.deepEqual(reusableWorkflowCalls(text), [], `${name}: ${REVIEWED}`);
    }
    const risky = 'jobs:\n  a:\n    uses: some/repo/.github/workflows/x.yml@0123\n  b:\n    steps:\n      - uses: actions/checkout@0123\n  c:\n    Uses: x/y/.github/workflows/z.yml@0123\n';
    assert.deepEqual(reusableWorkflowCalls(risky), ['uses: some/repo/.github/workflows/x.yml@0123', 'Uses: x/y/.github/workflows/z.yml@0123']);
  });

  it('uses only the actions reviewed to write no cache unasked', () => {
    for (const [name, text] of pullRequestRuns) {
      assert.deepEqual(unlistedActions(text), [], `${name}: ${REVIEWED}`);
    }
    const steps = [
      `      - uses: actions/checkout@${SHA} # v5.0.0`,
      `      - uses: 'github/codeql-action/init@${SHA}'`,
      `      - uses: actions/setup-go@${SHA} # v5.0.0`,
      `      - name: gradle`,
      `        uses: gradle/actions/setup-gradle@${SHA}`,
      `      - uses: astral-sh/setup-uv@${SHA}`,
      '      - uses: ./.github/actions/local',
      '      - uses: docker://alpine:3',
      `      - uses: actions/checkout/sub@${SHA}`,
      `      - uses: Actions/Checkout@${SHA}`,
      '    uses: org/repo/.github/workflows/x.yml@main',
    ].join('\n');
    assert.deepEqual(unlistedActions(steps), [
      `- uses: actions/setup-go@${SHA}`,
      `uses: gradle/actions/setup-gradle@${SHA}`,
      `- uses: astral-sh/setup-uv@${SHA}`,
      '- uses: ./.github/actions/local',
      '- uses: docker://alpine:3',
      `- uses: actions/checkout/sub@${SHA}`,
      `- uses: Actions/Checkout@${SHA}`,
      'uses: org/repo/.github/workflows/x.yml@main',
    ]);
  });

  it('reads each Actions cache write: a caching action, or a cache key as an input or an env key', () => {
    const risky = [
      '      - uses: actions/cache@0123 # v4.0.0',
      '      - uses: actions/cache/save@0123',
      "      - uses: 'someone/fast-cache-action@0123'",
      '      - uses: someone/caching-action@0123',
      '        with:',
      '          cache: npm',
      '          cache-dependency-path: package-lock.json',
      '          package-manager-cache: true',
      '          package-manager-cache: false',
      '          node-version: 22 # no cache: here',
      '          dependency-caching: true',
      '          caching: npm',
      '          trap-caching: true',
      '        env:',
      '          CODEQL_ACTION_DEPENDENCY_CACHING: true',
      '    cancel-in-progress: true',
    ].join('\n');
    assert.deepEqual(cacheWrites(risky), [
      '- uses: actions/cache@0123',
      '- uses: actions/cache/save@0123',
      "- uses: 'someone/fast-cache-action@0123'",
      '- uses: someone/caching-action@0123',
      'cache: npm',
      'cache-dependency-path: package-lock.json',
      'package-manager-cache: true',
      'dependency-caching: true',
      'caching: npm',
      'trap-caching: true',
      'CODEQL_ACTION_DEPENDENCY_CACHING: true',
    ]);
  });

  it("reads setup-node's own caching, on when package.json names a package manager, unless the step turns it off", () => {
    assert.equal(namesPackageManager({ name: 'x', devEngines: { runtime: { name: 'node' } } }), false);
    assert.equal(namesPackageManager({ packageManager: 'npm@11.0.0' }), true);
    assert.equal(namesPackageManager({ devEngines: { packageManager: { name: 'npm' } } }), true);
    assert.equal(namesPackageManager([]), true);
    const steps = [
      '      - uses: actions/setup-node@0123 # v5.0.0',
      '        with:',
      '          node-version: 22',
      '      - run: npm ci',
      '      - name: node, uncached',
      '        uses: actions/setup-node@0123',
      '        with:',
      '          package-manager-cache: false',
    ].join('\n');
    assert.deepEqual(setupNodeCaching(steps), ['- uses: actions/setup-node@0123']);
  });
});

describe("a workflow that runs main's copy on an outside author's trigger", () => {
  /** The line number of `line` in `lines`, as the run-line faults name it. */
  const lineOf = (lines: readonly string[], line: string): number => lines.indexOf(line) + 1;

  it('is found from its triggers: auto-merge.yml on pull_request_target, release.yml, release-merge.yml and release-promote.yml on workflow_run', () => {
    assert.deepEqual([...workflows.keys()].filter((name) => startsOn(workflows.get(name) ?? '', 'pull_request_target')), ['auto-merge.yml']);
    assert.deepEqual(
      [...workflows.keys()].filter((name) => startsOn(workflows.get(name) ?? '', 'workflow_run')).sort(),
      ['release-merge.yml', 'release-promote.yml', 'release.yml'],
    );
    assert.equal(startsOn('name: x\n', 'workflow_run'), true, 'triggers that cannot be read count as every event');
  });

  it('on pull_request_target runs no action, names no secret, splices no expression into a script and writes only contents and pull requests', () => {
    for (const [name, text] of workflows) {
      assert.deepEqual(pullRequestTargetFaults(text), [], `${name}: ${REVIEWED}`);
    }
    const clean = [
      '# Actions policy: "auto-merge pull_request_target" allows this file alone.',
      'on:',
      '  pull_request_target:',
      '    types: [opened]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  merge:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: write',
      '      pull-requests: write',
      '    steps:',
      '      - run: gh pr merge --auto "$URL"',
      '        env:',
      '          URL: ${{ github.event.pull_request.html_url }}',
      '          GH_TOKEN: ${{ github.token }}',
    ];
    assert.deepEqual(pullRequestTargetFaults(clean.join('\n')), []);
    const risky = [
      'on: pull_request_target',
      'permissions: write-all',
      'jobs:',
      '  a:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      actions: write',
      '      contents: write',
      '    steps:',
      `      - uses: actions/checkout@${SHA} # v5.0.0`,
      '      - run: echo ${{ github.event.pull_request.title }}',
      '      - run: |',
      '          echo ok',
      '          echo "${{ github.head_ref }}"',
      '        env:',
      '          T: ${{ secrets.T }}',
    ];
    assert.deepEqual(pullRequestTargetFaults(risky.join('\n')), [
      'no Actions policy named',
      `an action: - uses: actions/checkout@${SHA}`,
      'a secret: T: ${{ secrets.T }}',
      `an expression in a run line: ${lineOf(risky, '      - run: echo ${{ github.event.pull_request.title }}')}: echo \${{ github.event.pull_request.title }}`,
      `an expression in a run line: ${lineOf(risky, '          echo "${{ github.head_ref }}"')}: echo "\${{ github.head_ref }}"`,
      'top-level write-all',
      'a: actions: write',
    ]);
    assert.deepEqual(pullRequestTargetFaults('on: pull_request_target\njobs:\n  a:\n    runs-on: ubuntu-latest\n'), [
      'no Actions policy named',
      'no top-level permissions',
    ]);
    assert.deepEqual(
      pullRequestTargetFaults(`  # Actions policy: "x"\n${clean.slice(1).join('\n')}`),
      ['no Actions policy named'],
      'only a top-level comment names the policy',
    );
    assert.deepEqual(pullRequestTargetFaults('on: pull_request\npermissions: write-all\n'), [], 'another event is not held here');
  });

  it("on workflow_run checks out and downloads nothing the event names, and runs no job with a power on a fork's run", () => {
    for (const [name, text] of workflows) {
      assert.deepEqual(workflowRunFaults(text), [], `${name}: ${REVIEWED}`);
    }
    const clean = [
      'on:',
      '  workflow_run:',
      '    workflows: [ci]',
      '    types: [completed]',
      '  workflow_dispatch:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  gate:',
      '    if: >-',
      "      github.event_name != 'workflow_run' ||",
      '      github.event.workflow_run.head_repository.full_name == github.repository',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: write',
      '    outputs:',
      '      go: ${{ steps.check.outputs.go }}',
      '    steps:',
      `      - uses: actions/checkout@${SHA} # v5.0.0`,
      '      - id: check',
      '        run: echo "go=$GO" >> "$GITHUB_OUTPUT"',
      '        env:',
      '          GO: ${{ secrets.GO }}',
      '  publish:',
      '    needs: gate',
      "    if: needs.gate.outputs.go == 'true'",
      '    runs-on: ubuntu-latest',
      '    environment: release',
      '  after:',
      '    needs: [publish]',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "$T"',
      '        env:',
      '          T: ${{ secrets.T }}',
      '  report:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "$CONCLUSION"',
      '        env:',
      '          CONCLUSION: ${{ github.event.workflow_run.conclusion }}',
    ];
    assert.deepEqual(workflowRunFaults(clean.join('\n')), []);
    const risky = [
      'on:',
      '  workflow_run:',
      '    workflows: [ci]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - uses: actions/checkout@${SHA} # v5.0.0`,
      '        with:',
      '          ref: ${{ github.event.workflow_run.head_sha }}',
      '          repository: ${{ github.event.workflow_run.head_repository.full_name }}',
      `      - uses: actions/download-artifact@${SHA} # v5.0.0`,
      '        with:',
      '          run-id: ${{ github.event.workflow_run.id }}',
      '          github-token: ${{ github.token }}',
      '      - run: echo ${{ github.event.workflow_run.head_branch }}',
      '      - run: |',
      '          echo ok',
      '          echo "${{ github.event.workflow_run.display_title }}"',
      '  secret:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "$T"',
      '        env:',
      '          T: ${{ secrets.T }}',
      '  deploy:',
      '    runs-on: ubuntu-latest',
      '    environment: release',
      '  write:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: write',
      '  gate:',
      '    if: github.event.workflow_run.head_repository.full_name == github.repository',
      '    runs-on: ubuntu-latest',
      '  always:',
      '    needs: gate',
      '    if: always()',
      '    permissions:',
      '      contents: write',
      '  beside:',
      "    if: ${{ github.event_name == 'workflow_dispatch' }} x",
      '    environment: release',
      '  unknown:',
      "    if: github.event_name == 'workflow_dispatch' || vars.X == 'y'",
      '    environment: release',
    ];
    assert.deepEqual(workflowRunFaults(risky.join('\n')), [
      "a checkout of the event's ref: ${{ github.event.workflow_run.head_sha }}",
      "a checkout of the event's repository: ${{ github.event.workflow_run.head_repository.full_name }}",
      "another run's artifacts: run-id: ${{ github.event.workflow_run.id }}",
      "another run's artifacts: github-token: ${{ github.token }}",
      `an expression in a run line: ${lineOf(risky, '      - run: echo ${{ github.event.workflow_run.head_branch }}')}: echo \${{ github.event.workflow_run.head_branch }}`,
      `an expression in a run line: ${lineOf(risky, '          echo "${{ github.event.workflow_run.display_title }}"')}: echo "\${{ github.event.workflow_run.display_title }}"`,
      "secret: a secret on a fork's run",
      "deploy: an environment on a fork's run",
      "write: a write permission on a fork's run",
      "always: a write permission on a fork's run",
      "beside: an environment on a fork's run",
      "unknown: an environment on a fork's run",
    ]);
    assert.deepEqual(workflowRunFaults('on:\n  workflow_run:\n    workflows: [ci]\njobs:\n  a:\n    runs-on: ubuntu-latest\n'), [
      "a: a write permission on a fork's run",
    ], 'no top-level permissions leaves the default token, which may write');
  });

  it("reads a job's condition as it holds on a fork's workflow_run", () => {
    const none = new Set<string>();
    assert.equal(forkRunTruth('github.event.workflow_run.head_repository.full_name == github.repository', none), false);
    assert.equal(forkRunTruth('${{ github.repository == github.event.workflow_run.head_repository.full_name }}', none), false);
    assert.equal(forkRunTruth("github.event_name == 'workflow_run'", none), true);
    assert.equal(forkRunTruth("!(github.event_name == 'workflow_run')", none), false);
    assert.equal(forkRunTruth("inputs.tag != '' && success()", none), false);
    assert.equal(forkRunTruth("needs.a.result == 'success'", new Set(['a'])), false);
    assert.equal(forkRunTruth("needs.a.result == 'success'", none), undefined);
    for (const unread of ["github.actor == 'me'", 'a ==', "'it''s' ==", '${{ true }} x', 'true # x', '']) {
      assert.equal(forkRunTruth(unread, none), undefined, unread);
    }
  });

  it("holds the security re-check's rows (T6285): shared secrets, a kept line break, script secrets, indirect checkouts", () => {
    const head = 'on:\n  workflow_run:\n    workflows: [ci]\npermissions:\n  contents: read\n';
    assert.deepEqual(
      workflowRunFaults(`${head}env:\n  T: \${{ secrets.T }}\njobs:\n  a:\n    runs-on: ubuntu-latest\n`),
      ["a: a secret on a fork's run"],
      'a secret outside every job is held by every job',
    );
    const gate = '${{ github.event.workflow_run.head_repository.full_name == github.repository }}';
    for (const header of ['|', '>', '|+', '>+']) {
      const job = `jobs:\n  a:\n    if: ${header}\n      ${gate}\n    runs-on: ubuntu-latest\n    environment: release\n`;
      assert.deepEqual(workflowRunFaults(`${head}${job}`), ["a: an environment on a fork's run"], `a block if: ${header} keeps its line break`);
    }
    for (const header of ['|-', '>-']) {
      const job = `jobs:\n  a:\n    if: ${header}\n      ${gate}\n    runs-on: ubuntu-latest\n    environment: release\n`;
      assert.deepEqual(workflowRunFaults(`${head}${job}`), [], `a block if: ${header} strips it`);
    }
    const cache = [
      'on:',
      '  push:',
      '    branches: [main]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  a:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - uses: actions/cache@${SHA} # v4.0.0`,
      '        with:',
      '          path: ~/.npm',
      '          key: k',
      '      - run: |',
      '          npm publish --token "${{ secrets.NPM_TOKEN }}"',
    ].join('\n');
    assert.deepEqual(cacheFaults('x.yml', cache, false), ['a secret: npm publish --token "${{ secrets.NPM_TOKEN }}"']);
    const target = '# Actions policy: "t"\non: pull_request_target\npermissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - run: |\n          # ${{ secrets.T }}\n';
    assert.deepEqual(pullRequestTargetFaults(target), ['a secret: # ${{ secrets.T }}', 'an expression in a run line: 9: # ${{ secrets.T }}']);
    const checkout = (condition: string): string =>
      `${head}jobs:\n  a:\n${condition}    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${SHA} # v5.0.0\n        with:\n          ref: \${{ env.SHA }}\n`;
    assert.deepEqual(workflowRunFaults(checkout('')), ["a: a checkout of an expression's ref: ${{ env.SHA }} on a fork's run"]);
    assert.deepEqual(workflowRunFaults(checkout(`    if: ${gate}\n`)), [], 'a gated job may check out a ref it read');
    const script = `${head}jobs:\n  a:\n    steps:\n      - uses: actions/github-script@${SHA} # v8.0.0\n        with:\n          script: core.info('\${{ github.event.workflow_run.head_branch }}')\n`;
    assert.deepEqual(workflowRunFaults(script), [
      "an expression in a run line: 11: core.info('${{ github.event.workflow_run.head_branch }}')",
    ]);
  });
});

describe("the security review's probes past the first spec (T4687)", () => {
  /** Each probe, and the rule that now stops it; a probe aimed past another rule must pass the shape rule first. */
  const probes: readonly (readonly [string, string, (text: string) => readonly string[]])[] = [
    ['a # in quotes hides workflow_run', `on: {push: {branches: ['a #b']}, workflow_run: {workflows: [ci], types: [completed]}}\n`, shapeFaults],
    ['an escaped workflow_run', 'on:\n  "workflow\\x5frun":\n    workflows: [ci]\n', shapeFaults],
    ['an escaped pull_request_target', 'on:\n  "pull\\x5frequest_target": {}\n', shapeFaults],
    ['a quoted runs-on', 'on: pull_request\njobs:\n  a:\n    "runs-on": self-hosted\n', shapeFaults],
    ['a flow-map job', 'on: pull_request\njobs:\n  a: {runs-on: self-hosted, steps: [{run: x}]}\n', shapeFaults],
    ['a reusable call at a 4-space job indent', `on: pull_request\njobs:\n    a:\n        uses: org/repo/.github/workflows/x.yml@${SHA} # v1.0.0\n`, shapeFaults],
    ['a quoted local uses', 'on: pull_request\njobs:\n  a:\n    "uses": ./.github/workflows/x.yml\n', shapeFaults],
    ['a quoted cache uses', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - "uses": actions/cache/save@${SHA}\n        with: {path: x, key: y}\n`, shapeFaults],
    ['a quoted cache input', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-python@${SHA} # v5.0.0\n        with:\n          "cache": pip\n`, shapeFaults],
    ['a matrix decoy in a script', 'on: pull_request\njobs:\n  a:\n    steps:\n      - run: |\n          os: [ubuntu-latest]\n    strategy:\n      matrix:\n        os: ${{ fromJSON(vars.RUNNERS) }}\n    runs-on: ${{ matrix.os }}\n', unhostedRunners],
    ['an action that caches by default', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-go@${SHA} # v5.0.0\n        with:\n          go-version: '1.23'\n`, unlistedActions],
    ['a workflow_call callee', 'on: workflow_call\njobs:\n  a:\n    runs-on: self-hosted\n', unreviewedEvents],
  ];

  for (const [name, text, rule] of probes) {
    it(`stops ${name}`, () => {
      if (rule !== shapeFaults) assert.deepEqual(shapeFaults(text), [], 'the probe is in the shape, so the rule below is the one that stops it');
      assert.notDeepEqual(rule(text), [], text);
    });
  }
});

describe("the security re-check's probes (T4720)", () => {
  const job = `jobs:\n  a:\n    runs-on: self-hosted\n    steps:\n      - uses: actions/cache/save@${SHA} # v4.0.0\n`;
  const probes: readonly (readonly [string, string, (text: string) => readonly string[]])[] = [
    ['a pull_request_review run', `on: pull_request_review\n${job}`, unreviewedEvents],
    ['a pull_request_review_comment run', `on: pull_request_review_comment\n${job}`, unreviewedEvents],
    ['an issue_comment run', `on: issue_comment\n${job}`, unreviewedEvents],
    ['codeql dependency caching', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: github/codeql-action/init@${SHA} # v4.0.0\n        with:\n          dependency-caching: true\n`, cacheWrites],
    ['codeql dependency caching by env', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    env:\n      CODEQL_ACTION_DEPENDENCY_CACHING: true\n`, cacheWrites],
    ['a plain caching input', `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@${SHA} # v5.0.0\n        with:\n          caching: npm\n`, cacheWrites],
  ];

  for (const [name, text, rule] of probes) {
    it(`stops ${name}`, () => {
      assert.deepEqual(shapeFaults(text), [], 'the probe is in the shape, so the rule below is the one that stops it');
      assert.equal(runsPullRequestCode(text), true, 'the probe counts as running a pull request\'s code');
      assert.notDeepEqual(rule(text), [], text);
    });
  }
});

describe('codeql.yml', () => {
  const codeql = workflows.get('codeql.yml') ?? '';

  it('scans each pull request that changes code, each push to main, weekly and by hand', () => {
    const trigger = /^on:\n {2}push:\n {4}branches: \[main\]\n(?: {2}#.*\n)* {2}pull_request:\n {4}paths-ignore:\n {6}- '\*\*\/\*\.md'\n {6}- 'docs\/\*\*'\n {2}schedule:\n {4}- cron: '[\d* ]+'\n {2}workflow_dispatch:\n/m;
    assert.match(codeql, trigger);
  });

  it('filters only the pull request trigger, so every push to main is still scanned', () => {
    const push = /^ {2}push:\n((?: {4}.*\n)+)/m.exec(codeql)?.[1] ?? '';
    assert.doesNotMatch(push, /paths/);
    assert.equal(codeql.match(/paths-ignore:/g)?.length, 2, 'one for the pull request trigger, one for the dist');
  });

  it('scans the TypeScript with the security-extended queries and uploads with a job-scoped write token', () => {
    assert.match(codeql, /^ {4}permissions:\n {6}contents: read\n {6}security-events: write\n/m);
    assert.match(codeql, /^ {10}languages: javascript-typescript$/m);
    assert.match(codeql, /^ {10}build-mode: none$/m);
    assert.match(codeql, /^ {10}queries: security-extended$/m);
    assert.match(codeql, /^ {10}category: \/language:javascript-typescript$/m);
    const init = /github\/codeql-action\/init@([0-9a-f]{40})/.exec(codeql)?.[1];
    assert.ok(init !== undefined && codeql.includes(`github/codeql-action/analyze@${init}`), 'init and analyze run the same release');
  });

  it('skips the compiled dist, which would report each finding of the source twice', () => {
    assert.match(codeql, /^ {12}paths-ignore:\n {14}- plugins\/teamrig\/dist$/m);
  });

  it('cancels only an older pull request scan, never a scan of main', () => {
    assert.match(codeql, /^concurrency:\n {2}group: codeql-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/m);
  });

  it('stops after at most 20 minutes', () => {
    const minutes = /^ {4}timeout-minutes: (\d+)$/m.exec(codeql)?.[1];
    assert.ok(minutes !== undefined && Number(minutes) <= 20, `timeout-minutes: ${minutes}`);
  });
});

describe('dependabot.yml', () => {
  const dependabot = read('.github/dependabot.yml');
  const updates = new Map(
    dependabot
      .split(/^(?= {2}- package-ecosystem: )/m)
      .slice(1)
      .map((block) => [/^ {2}- package-ecosystem: (\S+)$/m.exec(block)?.[1] ?? '', block]),
  );

  it('proposes npm and GitHub Actions updates', () => {
    assert.match(dependabot, /^version: 2$/m);
    assert.deepEqual([...updates.keys()].sort(), ['github-actions', 'npm']);
  });

  it('proposes no release younger than 14 days, weekly, in one grouped pull request per ecosystem', () => {
    for (const [ecosystem, block] of updates) {
      assert.match(block, /^ {4}directory: \/$/m, ecosystem);
      assert.match(block, /^ {6}interval: weekly$/m, ecosystem);
      const days = /^ {4}cooldown:\n {6}default-days: (\d+)$/m.exec(block)?.[1];
      assert.ok(days !== undefined && Number(days) >= 14, `${ecosystem} cooldown: ${days}`);
      assert.match(block, /^ {4}groups:\n {6}[\w-]+:\n {8}patterns: \['\*'\]$/m, ecosystem);
    }
  });

  it('proposes no major of @types/node or typescript, which a maintainer moves by hand after a trial', () => {
    const ignored = /^ {4}ignore:\n((?: {6}- dependency-name: \S+\n {8}update-types: \['version-update:semver-major'\]\n)+)/m.exec(
      updates.get('npm') ?? '',
    )?.[1];
    const names = [...(ignored ?? '').matchAll(/dependency-name: '?([^'\s]+)'?/g)].map((match) => match[1]).sort();
    assert.deepEqual(names, ['@types/node', 'typescript']);
  });

  it('keeps @types/node on the major of the oldest Node the package supports', () => {
    const manifest: unknown = JSON.parse(read('package.json'));
    assert.ok(isManifest(manifest), 'package.json has engines.node and devDependencies');
    const oldest = /^>=(\d+)\./.exec(manifest.engines.node)?.[1];
    const types = /^(\d+)\./.exec(manifest.devDependencies['@types/node'] ?? '')?.[1];
    assert.ok(oldest !== undefined, `engines.node: ${manifest.engines.node}`);
    assert.equal(types, oldest);
  });
});

interface Manifest {
  engines: { node: string };
  devDependencies: Record<string, string>;
}

function isManifest(value: unknown): value is Manifest {
  if (!isRecord(value)) return false;
  const { engines, devDependencies } = value;
  if (!isRecord(engines) || !isRecord(devDependencies)) return false;
  return typeof engines['node'] === 'string' && Object.values(devDependencies).every((v) => typeof v === 'string');
}

describe('SECURITY.md', () => {
  it('routes a vulnerability report to a private advisory, not a public issue', () => {
    const policy = read('SECURITY.md');
    assert.ok(policy.includes('](https://github.com/teamrig/teamrig/security/advisories/new)'));
    assert.match(policy, /never in a public issue/);
  });
});
