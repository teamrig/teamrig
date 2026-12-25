import { createHash } from 'node:crypto';
import { ENV, type Env, type TeamPaths } from '../../core/home.ts';
import { ID_PATTERN, ID_RULE } from '../../core/ids.ts';
import { PlainLogFile } from '../../core/log-file.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { lineHash } from '../../inbox/line-hash.ts';
import { indexMarks } from '../../inbox/marks.ts';
import { InboxDir, JsonlMarkLog } from '../../inbox/store.ts';
import { unreadOf } from '../../inbox/unread.ts';
import {
  answerOf,
  checkInterfaceRange,
  DOCUMENTS,
  inboxBody,
  isDocumentName,
  isTurnId,
  parseInterfaceVersion,
  revisionText,
  tasksBody,
  unchangedAnswer,
  UnknownCursorError,
  type DocumentName,
  type InterfaceVersion,
  type RevisionParts,
  type TasksPage,
  type TurnsPage,
} from '../../interface/index.ts';
import { DOCUMENT_CONNECTORS } from '../../composition/document-connectors.ts';
import type { Roster } from '../../config/roster.ts';
import { RETAIN_DAYS } from '../../register/compaction.ts';
import { layoutPaths } from '../../register/layout.ts';
import { TASK_ID } from '../../register/model.ts';
import type { StatsRange } from '../../register/stats.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { sessionRef } from '../inputs.ts';
import { foundTeamOf, loadedConfig, lookForTeam, openKit, pastOrPresentIdOf, rosterOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { loadTree } from '../tree.ts';
import { configSource, teamlessConfigSource } from './read-config.ts';
import { conversationsSource } from './read-conversations.ts';
import { budgetSource } from './read-budget.ts';
import { goalsSource } from './read-goals.ts';
import { historySource } from './read-history.ts';
import { decisionsSource } from './read-decisions.ts';
import { ownerBatchSource } from './read-owner-batch.ts';
import { repliesSource } from './read-replies.ts';
import { usageSource } from './read-usage.ts';
import { statsSource } from './read-stats.ts';
import { stepsSource } from './read-steps.ts';
import { turnsSource } from './read-turns.ts';
import { rangeOf } from './stats.ts';
import { meetingsSource } from './read-meetings.ts';
import { planSource } from './read-plan.ts';
import { selfOf, sessionsSource } from './read-sessions.ts';
import { once } from '../../core/once.ts';
import { configProblemsOf, ScopeInputs, skippedOf, stampsOf, workingSetOf, type ConversationRef, type DocumentSource, type ReadScope, type ScopeMoved } from './read-source.ts';

/** How far back `inbox` serves the lines already read, when `--since` names no other reach. */
const READ_LINES_HOURS = 24;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The start of the UTC day `days` days before the one `now` falls in: where `--finished-within <days>` reaches back to. */
function finishedSinceOf(now: number, days: number): string {
  return new Date(Math.floor(now / DAY_MS) * DAY_MS - days * DAY_MS).toISOString();
}

/** What one run of `read` was asked for, checked as far as the command line and the environment alone allow. */
export interface ReadRequest {
  readonly documents: readonly DocumentName[];
  readonly team: string | undefined;
  readonly owner: string | undefined;
  /** Who is asking, by id or name: a label for whose inbox to serve, as `inbox status` takes it, never a proof. */
  readonly session: string | undefined;
  /** The host's own id of the conversation asking, which `sessions` answers `self` by; a label too. */
  readonly conversation: string | undefined;
  readonly sinceHours: number;
  /** The one task `history` is asked of. */
  readonly task: string | undefined;
  /** The range of calendar days `stats` counts over. */
  readonly range: StatsRange;
  /** The one page of `tasks` or `turns` asked (`--max-bytes`, `--after`); null serves each whole in one answer. */
  readonly page: TasksPage | TurnsPage | null;
  /** The one conversation `turns` is asked of, its session as typed (an id or a name). */
  readonly turnsOf: ConversationRef | undefined;
  /** How many days back `tasks` serves done and dropped tasks (`--finished-within`); null serves every one. */
  readonly finishedWithinDays: number | null;
  /** The revision the reader already holds of a document, for each it named with `--unless`. */
  readonly unless: ReadonlyMap<DocumentName, string>;
  readonly speaks: InterfaceVersion | undefined;
}

/** A revision as `read` serves one ({@link revisionOf}); `--unless` takes no other text. */
const REVISION_PATTERN = /^[0-9a-f]{16}$/;
const UNLESS_FORM = '--unless takes <document>=<revision>[,<document>=<revision>...], a revision being the 16 hex characters read answered';

/** A host's conversation id is opaque; this only keeps one a shell or a path could misread out of the run. */
const CONVERSATION_PATTERN = /^[\w.:-]{1,128}$/;

/** How each document of interface 1 is built for a team; a new document is one more entry. */
const SOURCES: Record<DocumentName, (scope: ReadScope) => DocumentSource> = {
  tasks: tasksSource,
  inbox: inboxSource,
  sessions: sessionsSource,
  meetings: meetingsSource,
  config: configSource,
  plan: planSource,
  goals: goalsSource,
  history: historySource(DOCUMENT_CONNECTORS),
  stats: statsSource(DOCUMENT_CONNECTORS),
  steps: stepsSource,
  replies: repliesSource(DOCUMENT_CONNECTORS),
  decisions: decisionsSource(DOCUMENT_CONNECTORS),
  usage: usageSource,
  'owner-batch': ownerBatchSource,
  budget: budgetSource,
  conversations: conversationsSource,
  turns: turnsSource,
};

/** The documents a run with no team is still answered: what a setup screen reads before there is a team to read. */
const TEAMLESS: Partial<Record<DocumentName, (runtime: CliRuntime, scopeRuntime: CliRuntime) => DocumentSource>> = {
  config: teamlessConfigSource,
};

/**
 * `teamrig read <document>... --json`: the read side of the public interface (docs/design/public-interface.md).
 * Each document asked is answered as one JSON line on stdout, in the order asked, and nothing else is ever written
 * there: a refusal goes to stderr, where every other command writes it to stdout, so a reader parses every stdout
 * line without telling answers from words. A run answers every document it was asked or none. It writes no file,
 * no mark and no lock.
 */
export async function read(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const request = requestOf(args, runtime.env);
  try {
    const answers = await answersOf(request, runtime);
    answers.forEach((answer) => runtime.out.stdout(JSON.stringify(answer)));
    return EXIT.ok;
  } catch (error) {
    if (error instanceof RefusedError) {
      runtime.out.stderr(`REFUSED ${error.message}`);
      return EXIT.refused;
    }
    throw error;
  }
}

/**
 * A run's request from its arguments: `read`'s own command line, or a query `teamrig serve` maps onto the same flags,
 * so both are held to the same checks.
 */
export function requestOf(args: ParsedArgs, env: Env): ReadRequest {
  const documents = documentsOf(args.positionals);
  if (!args.switches.has('json')) {
    throw new UsageError('read answers only as JSON in interface 1: add --json');
  }
  const typed = args.flags.get('interface');
  const speaks = typed === undefined ? undefined : parseInterfaceVersion(typed);
  if (typed !== undefined && speaks === undefined) {
    throw new UsageError(`--interface takes <major.minor>, such as 1.0; got "${typed}"`);
  }
  return {
    documents,
    ...scopeFlagsOf(args, env),
    ...documentFlagsOf(args, documents),
    unless: unlessOf(args.flags.get('unless'), documents),
    speaks,
  };
}

/** Whose documents a run reads: the flags every command of the interface takes alike, so a follower's scope is a read's. */
export type ScopeFlags = Pick<ReadRequest, 'team' | 'owner' | 'session' | 'conversation' | 'sinceHours'>;

export function scopeFlagsOf(args: ParsedArgs, env: Env): ScopeFlags {
  return {
    team: teamOf(args.flags.get('team')),
    owner: ownerOf(args.flags.get('owner')),
    session: askerOf(args.flags.get('session'), env),
    conversation: conversationOf(args.flags.get('conversation')),
    sinceHours: sinceHoursOf(args.flags.get('since')),
  };
}

/** What one document is asked of: the flags only a run naming that document takes, at their defaults when not given. */
export type DocumentFlags = Pick<ReadRequest, 'task' | 'range' | 'page' | 'turnsOf' | 'finishedWithinDays'>;

export function documentFlagsOf(args: ParsedArgs, documents: readonly DocumentName[]): DocumentFlags {
  return {
    task: taskOf(args.flags.get('task'), documents),
    range: statsRangeOf(args.flags.get('range'), documents),
    page: pageOf(args.flags.get('max-bytes'), args.flags.get('after'), documents),
    turnsOf: turnsOfOf(args.flags.get('turns-of'), documents),
    finishedWithinDays: finishedWithinOf(args.flags.get('finished-within'), documents),
  };
}

/**
 * `--finished-within <days>`: serve `tasks` with only the done and dropped tasks of the last that many days, so a
 * reader drawing what is in hand does not fold the team's whole past. Refused on a run that does not ask for `tasks`,
 * as `--max-bytes` is.
 */
function finishedWithinOf(typed: string | undefined, documents: readonly DocumentName[]): number | null {
  if (typed === undefined) {
    return null;
  }
  if (!documents.includes('tasks')) {
    throw new UsageError('--finished-within narrows tasks, and this run does not ask for tasks');
  }
  if (!/^[1-9]\d{0,4}$/.test(typed)) {
    throw new UsageError(`--finished-within takes whole days, such as 7; got "${typed}"`);
  }
  return Number(typed);
}

/**
 * `--max-bytes` and `--after`: one page of `tasks` or `turns`, for a reader whose run output is capped.
 * `--max-bytes` asks for the page and `--after` continues it from the `next` the page before answered, so `--after`
 * alone is refused, and both are refused on a run that asks for neither, as `--task` is without `history`. A run
 * asking for both may take the first page of each, but one `--after` names a place in one of them alone.
 */
function pageOf(maxBytes: string | undefined, after: string | undefined, documents: readonly DocumentName[]): TasksPage | TurnsPage | null {
  if (maxBytes === undefined) {
    if (after !== undefined) {
      throw new UsageError('--after continues a page of tasks or turns: give it with --max-bytes');
    }
    return null;
  }
  const [tasks, turns] = [documents.includes('tasks'), documents.includes('turns')];
  if (!tasks && !turns) {
    throw new UsageError('--max-bytes pages tasks and turns, and this run asks for neither');
  }
  if (!/^[1-9]\d{0,9}$/.test(maxBytes)) {
    throw new UsageError(`--max-bytes takes a whole number of bytes, such as 1000000; got "${maxBytes}"`);
  }
  if (after !== undefined && tasks && turns) {
    throw new UsageError('--after continues the page of one document, and this run asks for both tasks and turns: ask for them apart');
  }
  if (after !== undefined && tasks && !TASK_ID.test(after)) {
    throw new UsageError(`--after takes a task id, such as T12; got "${after}"`);
  }
  if (after !== undefined && turns && !isTurnId(after)) {
    throw new UsageError(`--after takes the id of a line of turns, such as 2030-01-08T09.12; got "${after}"`);
  }
  return { after: after ?? null, maxBytes: Number(maxBytes) };
}

/**
 * `--unless`: the revision the reader holds of each document it names, one flag with a comma list since a flag is
 * taken once. An entry is refused unless it names a document this run asks, once, with a revision of the shape
 * `read` serves: a typo then fails loudly, where a revision that could never match would only cost the full answer
 * on every run.
 */
function unlessOf(typed: string | undefined, documents: readonly DocumentName[]): ReadonlyMap<DocumentName, string> {
  const held = new Map<DocumentName, string>();
  if (typed === undefined) {
    return held;
  }
  for (const entry of typed.split(',')) {
    const [name, revision, ...rest] = entry.split('=');
    if (name === undefined || revision === undefined || rest.length > 0 || !REVISION_PATTERN.test(revision)) {
      throw new UsageError(`${UNLESS_FORM}; got "${entry}"`);
    }
    if (!isDocumentName(name)) {
      throw new UsageError(`--unless names an unknown document "${name}"; the documents are ${DOCUMENTS.join(', ')}`);
    }
    if (!documents.includes(name)) {
      throw new UsageError(`--unless names ${name}, which this run does not ask for`);
    }
    if (held.has(name)) {
      throw new UsageError(`--unless names ${name} twice`);
    }
    held.set(name, revision);
  }
  return held;
}

/** `--team` names a folder of the kit home, so it is held to an id's shape before the tree is asked about it. */
function teamOf(typed: string | undefined): string | undefined {
  if (typed !== undefined && !ID_PATTERN.test(typed)) {
    throw new UsageError(`--team "${typed}" is not a team id (${ID_RULE})`);
  }
  return typed;
}

/** `--owner` only filters the tasks served, and is held to a session's shape all the same, as `--session` is. */
function ownerOf(typed: string | undefined): string | undefined {
  return typed === undefined ? undefined : sessionRef('--owner', typed);
}

/**
 * `--task`: the one task `history` serves. It is held to a task id's shape, and refused on a run that does not ask
 * for `history`: no other document reads it, so there it could only be a mistake left unsaid.
 */
function taskOf(typed: string | undefined, documents: readonly DocumentName[]): string | undefined {
  if (typed === undefined) {
    return undefined;
  }
  if (!TASK_ID.test(typed)) {
    throw new UsageError(`--task takes a task id, such as T12; got "${typed}"`);
  }
  if (!documents.includes('history')) {
    throw new UsageError('--task names the task history is asked of, and this run does not ask for history');
  }
  return typed;
}

/**
 * `--range`: the days `stats` and `usage` count over, `7d` when the run gives none, as `teamrig stats` reads it. It
 * is refused on a run that asks for neither, as `--task` is without `history`.
 */
function statsRangeOf(typed: string | undefined, documents: readonly DocumentName[]): StatsRange {
  if (typed !== undefined && !documents.includes('stats') && !documents.includes('usage')) {
    throw new UsageError('--range names the days stats and usage are counted over, and this run asks for neither');
  }
  return rangeOf(typed);
}

/**
 * `--turns-of <session>/<conversation id>`: the one conversation `turns` serves, both halves as a `conversations` row
 * gives them. It is refused on a run that does not ask for `turns`, as `--task` is without `history`.
 */
function turnsOfOf(typed: string | undefined, documents: readonly DocumentName[]): ConversationRef | undefined {
  if (typed === undefined) {
    return undefined;
  }
  const slash = typed.indexOf('/');
  const conversation = typed.slice(slash + 1);
  if (slash < 1 || !CONVERSATION_PATTERN.test(conversation)) {
    throw new UsageError(`--turns-of takes <session>/<conversation id>, as a row of conversations names them; got "${typed}"`);
  }
  if (!documents.includes('turns')) {
    throw new UsageError('--turns-of names the conversation turns is asked of, and this run does not ask for turns');
  }
  return { session: sessionRef('--turns-of', typed.slice(0, slash)), conversation };
}

function conversationOf(typed: string | undefined): string | undefined {
  if (typed !== undefined && !CONVERSATION_PATTERN.test(typed)) {
    throw new UsageError('--conversation takes the host\'s conversation id: 1 to 128 letters, digits, "_", ".", ":" or "-"');
  }
  return typed;
}

/** Who is asking: `--session`, else the session variable; undefined with neither, which only `inbox` minds. */
function askerOf(flag: string | undefined, env: Env): string | undefined {
  const name = flag ?? env[ENV.session]?.trim();
  return name === undefined || name === '' ? undefined : sessionRef('--session', name);
}

function sinceHoursOf(typed: string | undefined): number {
  if (typed === undefined) {
    return READ_LINES_HOURS;
  }
  if (!/^\d{1,5}$/.test(typed)) {
    throw new UsageError(`--since takes whole hours, such as ${READ_LINES_HOURS}; got "${typed}"`);
  }
  return Number(typed);
}

function documentsOf(names: readonly string[]): DocumentName[] {
  if (names.length === 0) {
    throw new UsageError(`read needs a document: ${DOCUMENTS.join(', ')}`);
  }
  const documents: DocumentName[] = [];
  for (const name of names) {
    if (!isDocumentName(name)) {
      throw new UsageError(`unknown document "${name}"; the documents are ${DOCUMENTS.join(', ')}`);
    }
    if (documents.includes(name)) {
      throw new UsageError(`document ${name} is asked twice`);
    }
    documents.push(name);
  }
  return documents;
}

/**
 * Whose teams a read may reach. `session`: a session's own team and the teams above it, as `teamrig read` serves
 * any caller. `kit`: whichever team of the kit home `--team` names, the reach of `teamrig serve`, whose callers are
 * the person's own browser behind the service's gate; a run that names no team still reads the caller's own.
 */
export type ReadReach = 'session' | 'kit';

/**
 * The answers a long-lived reader keeps by revision, so a second read of a document nothing changed is not built
 * again. An answer is only reused at the revision it was built at, which is what `--unless` already trusts: a reader
 * told `unchanged` keeps the answer it holds, so serving that same answer again is no staler than the interface is.
 */
export interface AnswerCache {
  get(key: string, revision: string): object | undefined;
  set(key: string, revision: string, answer: object): void;
}

export interface AnswerOptions {
  readonly reach: ReadReach;
  /** Where built answers are kept between runs; none builds every answer asked. */
  readonly cache?: AnswerCache | undefined;
}

/** The answers to a request, one per document asked, in the order asked, or a refusal of the whole run. */
export async function answersOf(request: ReadRequest, runtime: CliRuntime, options: AnswerOptions = { reach: 'session' }): Promise<object[]> {
  const range = checkInterfaceRange(request.speaks);
  if (!range.served) {
    throw new RefusedError(range.reason);
  }
  const { team, sources, warnings } = await sourcesOf(request, runtime, options.reach);
  const answers: object[] = [];
  for (const [name, source] of sources) {
    const revision = revisionOf(await source.parts());
    if (request.unless.get(name) === revision) {
      // The reader holds this revision: its files' stamps were read to know it, and nothing is folded or built.
      answers.push(unchangedAnswer(name, revision));
      continue;
    }
    const key = answerKeyOf(team, name, request);
    const kept = options.cache?.get(key, revision);
    if (kept !== undefined) {
      answers.push(kept);
      continue;
    }
    const built = await source.build();
    const answer = answerOf(name, revision, [...warnings, ...built.problems], built.body);
    options.cache?.set(key, revision, answer);
    answers.push(answer);
  }
  return answers;
}

/** Everything but the files an answer is built from: two requests of one key and one revision get the same answer. */
function answerKeyOf(team: string | null, document: DocumentName, request: ReadRequest): string {
  return JSON.stringify([
    team,
    document,
    request.owner ?? null,
    request.session ?? null,
    request.conversation ?? null,
    request.sinceHours,
    request.task ?? null,
    request.range,
    request.page,
    request.turnsOf ?? null,
    request.finishedWithinDays,
  ]);
}

/** What one run answers from: each document asked with its source, in the order asked. */
export interface ReadSources {
  /** The team read, or null for a run answered with no team ({@link TEAMLESS}). */
  readonly team: string | null;
  readonly sources: ReadonlyMap<DocumentName, DocumentSource>;
  /** What every document of the run carries in its problems. */
  readonly warnings: readonly string[];
  /** Whether any file or folder the scope read at start moved since it was loaded. */
  readonly scopeMoved: ScopeMoved;
}

/**
 * The sources of the documents asked. A run with no team is answered only when every document asked has an answer
 * for one ({@link TEAMLESS}) and no `--team` is named; any other is refused as every command with no team is, since
 * a run answers every document it was asked or none. In the `kit` reach a team named is read as its own, so the
 * caller's team, which a service started outside any project has none of, is never looked for.
 */
export async function sourcesOf(request: ReadRequest, runtime: CliRuntime, reach: ReadReach = 'session'): Promise<ReadSources> {
  const inputs = new ScopeInputs(runtime.files);
  const scopeRuntime: CliRuntime = { ...runtime, files: inputs.tracker() };
  const own = reach === 'kit' && request.team !== undefined ? request.team : await callerTeamOf(request, runtime, scopeRuntime);
  if (typeof own !== 'string') {
    return { team: null, sources: own, warnings: [], scopeMoved: (files) => inputs.moved(files) };
  }
  const scope = await scopeOf(request, runtime, scopeRuntime, own);
  return {
    team: scope.kit.paths.team,
    sources: new Map(request.documents.map((name) => [name, SOURCES[name](scope)])),
    warnings: scope.warnings,
    scopeMoved: (files) => inputs.moved(files),
  };
}

/** The caller's own team, or the teamless sources when the caller has none and every document asked has one. */
async function callerTeamOf(
  request: ReadRequest,
  runtime: CliRuntime,
  scopeRuntime: CliRuntime,
): Promise<string | ReadonlyMap<DocumentName, DocumentSource>> {
  const found = await lookForTeam(scopeRuntime);
  if (found.kind === 'none' && request.team === undefined) {
    const teamless = new Map<DocumentName, DocumentSource>();
    for (const name of request.documents) {
      const source = TEAMLESS[name]?.(runtime, scopeRuntime);
      if (source !== undefined) {
        teamless.set(name, source);
      }
    }
    if (teamless.size === request.documents.length) {
      return teamless;
    }
  }
  return foundTeamOf(found).team;
}

/**
 * The documents `events --publish` writes for the whole team (T5655), so each tab reads one built copy instead of
 * spawning a `read` of its own. Each is the team-wide view: no owner, no conversation. `inbox` is one session's and
 * `meetings`, `goals`, `history`, `stats`, `replies`, `decisions` and `usage` are read on demand, so none of them is
 * published. `conversations` and `turns` never may be: they are people's own words, which stay out of the shared folder.
 */
export const PUBLISHED_DOCUMENTS = ['tasks', 'sessions', 'config', 'plan', 'steps'] as const satisfies readonly DocumentName[];

/**
 * How many days back the published `tasks` serves done and dropped tasks, when `--finished-within` names no other:
 * compaction's RETAIN_DAYS, so a tab reading the published copy holds every finished task the working set still has,
 * as a tab asking `read tasks --finished-within` of the same days does (T5999).
 */
export const PUBLISHED_FINISHED_WITHIN_DAYS = RETAIN_DAYS;

/** What `events --publish` builds from: the published documents' sources, and each session's inbox for its stamps. */
export interface PublishedSources {
  readonly paths: TeamPaths;
  readonly documents: ReadonlyMap<DocumentName, DocumentSource>;
  /** Each session's inbox source, by session id, of which only the revision is published: its lines stay a `read`. */
  readonly inboxes: ReadonlyMap<string, DocumentSource>;
  readonly warnings: readonly string[];
  /** Whether any file or folder the scope read at start moved since it was loaded. */
  readonly scopeMoved: ScopeMoved;
}

/** What a publisher is asked of: `--finished-within` (null for {@link PUBLISHED_FINISHED_WITHIN_DAYS}) and `--since`. */
export type PublishFlags = Pick<ReadRequest, 'finishedWithinDays' | 'sinceHours'>;

/** The sources `events --publish` builds from, always of the caller's own team and of no one session. */
export async function publishedSourcesOf(flags: PublishFlags, runtime: CliRuntime): Promise<PublishedSources> {
  const inputs = new ScopeInputs(runtime.files);
  const scopeRuntime: CliRuntime = { ...runtime, files: inputs.tracker() };
  const own = foundTeamOf(await lookForTeam(scopeRuntime)).team;
  const request: ReadRequest = {
    documents: PUBLISHED_DOCUMENTS,
    team: undefined,
    owner: undefined,
    session: undefined,
    conversation: undefined,
    sinceHours: flags.sinceHours,
    task: undefined,
    range: rangeOf(undefined),
    page: null,
    turnsOf: undefined,
    finishedWithinDays: flags.finishedWithinDays ?? PUBLISHED_FINISHED_WITHIN_DAYS,
    unless: new Map(),
    speaks: undefined,
  };
  const scope = await scopeOf(request, runtime, scopeRuntime, own);
  return {
    paths: scope.kit.paths,
    documents: new Map(PUBLISHED_DOCUMENTS.map((name) => [name, SOURCES[name](scope)])),
    inboxes: new Map(scope.roster.ids.map((id) => [id, inboxSource({ ...scope, asker: id })])),
    warnings: scope.warnings,
    scopeMoved: (files) => inputs.moved(files),
  };
}

/**
 * The team a run reads: the caller's own, or with `--team` one above it in its tree, whose work the caller's team
 * is part of. Any other team is refused, a team below too: what a team shows the ones above it is its own call.
 * With `--conversation` and no session named, the asker is the session of the caller's team that conversation runs
 * in, so a host that knows only its conversation still reads its own inbox.
 */
async function scopeOf(request: ReadRequest, runtime: CliRuntime, scopeRuntime: CliRuntime, own: string): Promise<ReadScope> {
  const tree = once(() => loadTree(scopeRuntime));
  const team = request.team ?? own;
  if (team !== own && !(await tree()).tree.ancestorsOf(own).includes(team)) {
    throw new RefusedError(`read serves your own team (${own}) and the teams above it; --team ${team} names neither`);
  }
  const kit = await openKit(scopeRuntime, team);
  const load = loadedConfig(kit);
  const roster = await rosterOf(scopeRuntime, kit, load.config);
  const conversation = request.conversation ?? null;
  const self = conversation === null ? null : await selfOf(scopeRuntime, await tree(), own, conversation);
  return {
    runtime,
    own,
    kit,
    config: load.config,
    roster,
    owner: request.owner === undefined ? null : pastOrPresentIdOf(roster, request.owner),
    asker: request.session ?? (self?.team === own ? self.session : null),
    conversation,
    self,
    tree,
    sinceHours: request.sinceHours,
    task: request.task ?? null,
    range: request.range,
    page: request.page,
    turnsOf: request.turnsOf === undefined ? null : { ...request.turnsOf, session: pastOrPresentIdOf(roster, request.turnsOf.session) },
    finishedWithinDays: request.finishedWithinDays,
    warnings: configProblemsOf(kit.paths, load),
  };
}

/**
 * The revision a document's parts hash to. This teamrig's own version is hashed in beside them: a release may
 * change what the same files are served as with no new interface version (a fixed builder, a new secret shape), and
 * a reader must not be told `unchanged` across it.
 */
export function revisionOf(parts: RevisionParts): string {
  return createHash('sha256').update(KIT_VERSION).update('\n').update(revisionText(parts)).digest('hex').slice(0, 16);
}

/**
 * `tasks`: the register's working set. It reads the config (the owner's marker, the secret shapes, the sessions),
 * the renames (a session's name), the register's snapshot and its events after it. The archive's segments count by
 * name, so one that went missing and came back changes the revision as it changes the answer: a segment is written
 * once, and a folder's own stamp does not move with its entries on every file system. A page asked is no part of
 * the revision: every page carries the whole set's, so a reader paging through knows the set moved between pages.
 * `--finished-within` is, by the moment it reaches back to: the start of a UTC day, so the answer and its revision
 * move once a day as old tasks leave it, never on every read.
 */
function tasksSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, roster } = scope;
  const layout = layoutPaths(kit.paths.events);
  const finishedSince = scope.finishedWithinDays === null ? null : finishedSinceOf(runtime.clock.now(), scope.finishedWithinDays);
  return {
    async parts() {
      return {
        document: 'tasks',
        args: [
          ['team', kit.paths.team],
          ['owner', scope.owner],
          ['finishedSince', finishedSince],
        ],
        stamps: [
          ...(await stampsOf(runtime, [kit.load.path, kit.paths.renames, layout.snapshot, layout.tail])),
          (await runtime.files.list(layout.archive)).join(','),
        ],
      };
    },
    async build() {
      const register = await workingSetOf(runtime, kit.paths, layout);
      try {
        const body = tasksBody({
          tasks: register.tasks.values(),
          retired: register.retired,
          owner: scope.owner,
          shapes: new SecretScanner(config.register.secretPatterns),
          connectors: DOCUMENT_CONNECTORS,
          names: { owner: config.register.ownerSource, connectors: DOCUMENT_CONNECTORS, nameOf: (session) => roster.nameOf(session) },
          page: scope.page,
          finishedSince,
        });
        return { body, problems: register.problems };
      } catch (error) {
        if (error instanceof UnknownCursorError) {
          throw new RefusedError(error.message);
        }
        throw error;
      }
    },
  };
}

/**
 * `inbox`: the asking session's own inbox, its unread lines and the read ones of the last `--since` hours. It reads
 * the config (the secret shapes, the session's name), the renames, the session's inbox file and the read marks, and
 * never `readInbox`, which marks the lines read. The clock is no part of its revision: a line leaves the window with
 * no file changing, so a reader holding an unchanged revision applies the window again over the `at` it holds.
 */
function inboxSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, roster } = scope;
  if (kit.paths.team !== scope.own) {
    throw new UsageError(`inbox is the asking session's own, in its own team (${scope.own}): ask for it without --team`);
  }
  if (scope.asker === null) {
    const held = scope.conversation === null ? '' : `no session of team ${scope.own} holds conversation ${scope.conversation}; `;
    throw new UsageError(`inbox is one session's: ${held}name it with --session (or $${ENV.session})`);
  }
  const session = inboxSessionOf(roster, scope.asker);
  const inboxes = new InboxDir(runtime.files, kit.paths.inbox);
  const marks = new JsonlMarkLog(new PlainLogFile(runtime.files, kit.paths.inboxMarks));
  return {
    async parts() {
      return {
        document: 'inbox',
        args: [
          ['team', kit.paths.team],
          ['session', session],
          ['since', String(scope.sinceHours)],
        ],
        stamps: await stampsOf(runtime, [kit.load.path, kit.paths.renames, inboxes.pathOf(session), kit.paths.inboxMarks]),
      };
    },
    async build() {
      const lines = (await inboxes.lines(session)) ?? [];
      const log = await marks.read();
      const mark = indexMarks(log.marks).byArea.get(session) ?? null;
      const body = inboxBody({
        session: { id: session, name: roster.nameOf(session) ?? session },
        lines,
        unread: mark === null ? null : unreadOf(session, lines, mark, lineHash).lines.length,
        readSince: runtime.clock.now() - scope.sinceHours * HOUR_MS,
        keyOf: lineHash,
        connectors: DOCUMENT_CONNECTORS,
        shapes: new SecretScanner(config.register.secretPatterns),
      });
      return { body, problems: skippedOf(kit.paths, kit.paths.inboxMarks, log) };
    },
  };
}

/**
 * The session whose inbox is served: one the team has now, by id or by any name it has had. Any other is refused
 * before its inbox file is named, a session the team once had too: the id becomes a file's name, so only an id the
 * config holds may be one, where `--owner`, which builds no path, also takes an id the team no longer has.
 */
function inboxSessionOf(roster: Roster, asker: string): string {
  const found = roster.lookup(asker);
  if (!found.ok) {
    throw new RefusedError(found.error);
  }
  return found.id;
}
