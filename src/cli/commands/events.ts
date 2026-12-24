import { changedFrame, DOCUMENTS, helloFrame, isDocumentName, movedDocuments, type DocumentName, type DocumentRevision } from '../../interface/index.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { UnreadableConfigError } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { Publisher, type InboxRevision } from './events-publish.ts';
import {
  documentFlagsOf,
  PUBLISHED_DOCUMENTS,
  publishedSourcesOf,
  revisionOf,
  scopeFlagsOf,
  sourcesOf,
  type PublishedSources,
  type ReadRequest,
} from './read.ts';
import type { DocumentSource, ScopeMoved } from './read-source.ts';
import type { FolderWatch } from '../../core/folder-signals.ts';
import { ReachedFolders } from '../../core/reached-folders.ts';
import { resolveKitHome, type Env } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { CurrentVersionReader, newerVersion } from '../../kit/newer-current.ts';

/** How long the follower waits between two looks at its documents' files; every change inside one wait is one frame. */
export const EVENTS_PASS_MS = 1_000;

/** The longest the follower goes without a look while its folders tell of no change, for a change they missed. */
export const EVENTS_FALLBACK_MS = 30_000;

const DOCUMENTS_FORM = `--documents takes <document>[,<document>...]; the documents are ${DOCUMENTS.join(', ')}`;

/** Problem surfaced on published documents while a mid-write team config cannot be parsed during reload. */
export const RELOAD_RETRY_PROBLEM = 'team config could not be read during reload; serving the last good scope and retrying';

/** Raised when a publisher's reload resolves to a different team than the one whose lock it holds. */
class TeamChangedError extends Error {
  readonly from: string;
  readonly to: string;
  constructor(from: string, to: string) {
    super(`team changed from ${from} to ${to}`);
    this.from = from;
    this.to = to;
  }
}

/**
 * `teamrig events --json`: the events side of the public interface (docs/design/public-interface.md), as a follower
 * a program starts and reads. Each frame is one JSON line on stdout and nothing else is ever written there: `hello`
 * first, naming every followed document with its revision, then a `changed` frame naming the documents whose
 * revision moved, at most one each {@link EVENTS_PASS_MS}. A frame names documents and revisions only, so the reader
 * runs `read --unless` for what it wants of them. A refusal goes to stderr before the first frame, as `read`'s does.
 *
 * It looks only at the stamps `read` hashes a revision from: it folds no register, builds no document, and writes no
 * file, no mark and no lock. With `--publish` it also builds the team-wide documents and writes them for every tab
 * to read, under the publisher's lock (events-publish.ts, T5655); a second publisher of the team ends at once. Its
 * frame for a document it publishes follows that document's file and the index, one frame each (T7844). It ends with exit 0 once the process that started it is gone or its stdout's reader is;
 * the reader's end is seen only at a frame's write, so with nothing changing it is the starter's end that stops it.
 * It also ends with exit 0, an `ENDED` line on stderr, once `<kit home>/current` moves to a version newer than its own
 * (T5813): a follower left on an old version after an update ran on for days. A version current already named at its
 * start ends nothing, so a reader whose CLI lags the kit (a plugin cache not yet updated) is never ended in a loop;
 * the reader starts it again, from wherever it finds the CLI then.
 *
 * When any file or folder the scope read at start moves (such as a config migration, setting edit, rename or roster
 * change), the scope and its sources reload before computing revisions or building published documents; while the
 * settings file cannot be read halfway through a write, the last good scope stays in place and the next pass retries.
 */
export async function events(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const publish = args.switches.has('publish');
  const request = publish ? publishRequestOf(args, runtime) : followRequestOf(args, runtime.env);
  const reached = new ReachedFolders(runtime.files);
  const open = (): Promise<Followed> => followedOf(request, publish, { ...runtime, files: reached });
  let followed: Followed;
  try {
    followed = await open();
  } catch (error) {
    if (error instanceof RefusedError) {
      runtime.out.stderr(`REFUSED ${error.message}`);
      return EXIT.refused;
    }
    throw error;
  }
  const initialTeam = followed.published?.paths.team;
  let publisher: Publisher | undefined;
  const looks = new Looks(runtime, reached, followed, resolveKitHome(runtime.env, runtime.userHome), open, (next) => {
    if (initialTeam !== undefined && next.published?.paths.team !== initialTeam) {
      throw new TeamChangedError(initialTeam, next.published?.paths.team ?? '(none)');
    }
    if (next.published !== undefined) {
      publisher?.use(next.published);
    }
  });
  publisher =
    followed.published === undefined
      ? undefined
      : await Publisher.start(runtime, followed.published, {
          sync: async () => ((await looks.sync(true)) === 'unreadable' ? looks.retryProblem() ?? RELOAD_RETRY_PROBLEM : undefined),
          moved: (onlyFolders) => looks.scopeMoved(onlyFolders),
          recordFolders: (fn) => reached.record(fn),
        });
  if (followed.published !== undefined && publisher === undefined) {
    runtime.out.stderr(`ENDED another events --publish serves team ${followed.published.paths.team}; read what it publishes`);
    return EXIT.ok;
  }
  const watching = await runtime.starters.watch();
  const ended = (): boolean => watching.stop.aborted || runtime.out.closed?.aborted === true;
  const published = async (look: Look, announce: (written: DocumentRevision) => void): Promise<boolean> => {
    if (publisher === undefined) {
      return true;
    }
    publisher.looked({ documents: look.revisions, inbox: look.inbox });
    return publisher.pass(announce);
  };
  const overtaken = (): ExitCode => {
    runtime.out.stderr(`ENDED another events --publish took team ${followed.published?.paths.team ?? ''} over; read what it publishes`);
    return EXIT.ok;
  };
  try {
    looks.beginPass();
    const first = await looks.look();
    // The first pass is told by hello, which names each published document at the revision its file holds.
    if (!(await published(first, () => undefined))) {
      return overtaken();
    }
    const told = new Told(first.revisions.map(({ document, revision }) => ({ document, revision: publisher?.revisionOf(document) ?? revision })));
    let last = first;
    runtime.out.stdout(JSON.stringify(helloFrame(told.revisions())));
    const tell = (now: readonly DocumentRevision[]): void => {
      const frame = changedFrame(told.take(now));
      if (frame !== undefined) {
        runtime.out.stdout(JSON.stringify(frame));
      }
    };
    while (!ended()) {
      await runtime.sleep(EVENTS_PASS_MS);
      if (ended()) {
        break;
      }
      looks.beginPass();
      if (looks.due()) {
        last = await looks.look();
        const superseding = last.current === first.current ? undefined : newerVersion(last.current, KIT_VERSION);
        if (superseding !== undefined) {
          runtime.out.stderr(`ENDED teamrig ${superseding} is installed, and this follower ran ${KIT_VERSION}; start it again`);
          return EXIT.ok;
        }
        tell(last.revisions.filter((entry) => !awaitsBuild(entry, followed.published, publisher)));
      }
      // A publisher passes every wait, a look or not: a build its gap held back is due with no new change.
      if (!(await published(last, (written) => tell([written])))) {
        return overtaken();
      }
    }
    return EXIT.ok;
  } catch (error) {
    if (error instanceof TeamChangedError) {
      runtime.out.stderr(`ENDED team changed from ${error.from} to ${error.to}; start events --publish again`);
      return EXIT.ok;
    }
    if (error instanceof RefusedError) {
      runtime.out.stderr(`REFUSED ${error.message}`);
      return EXIT.refused;
    }
    throw error;
  } finally {
    looks.close();
    watching.close();
    await publisher?.close();
  }
}

/** The revision of each followed document the reader was last told of. */
class Told {
  private readonly held: Map<DocumentName, string | null>;

  constructor(revisions: readonly DocumentRevision[]) {
    this.held = new Map(revisions.map(({ document, revision }) => [document, revision]));
  }

  revisions(): DocumentRevision[] {
    return [...this.held].map(([document, revision]) => ({ document, revision }));
  }

  /** The documents of `now` at another revision than the one told, which from here on count as told. */
  take(now: readonly DocumentRevision[]): readonly DocumentRevision[] {
    const moved = movedDocuments(this.revisions(), now);
    moved.forEach(({ document, revision }) => this.held.set(document, revision));
    return moved;
  }
}

/**
 * Whether a look's revision is told only once the publisher wrote it: a published document's, unless its file holds
 * that revision already. One whose files cannot be stamped (null) is never built, so the look tells of it.
 */
function awaitsBuild({ document, revision }: DocumentRevision, published: PublishedSources | undefined, publisher: Publisher | undefined): boolean {
  return published?.documents.has(document) === true && revision !== null && publisher?.revisionOf(document) !== revision;
}

/** What a look reads from, and how it detects when the scope's loaded settings have moved. */
export interface FollowTarget {
  readonly sources: ReadonlyMap<DocumentName, DocumentSource>;
  readonly inboxes: ReadonlyMap<string, DocumentSource>;
  readonly scopeMoved: ScopeMoved;
}

/** What a run follows: the documents its frames name, and with `--publish` what it publishes. */
interface Followed extends FollowTarget {
  readonly published: PublishedSources | undefined;
}

/**
 * The sources a run follows. A publisher's frames name the published documents, and the asking session's inbox when
 * `--session` names one, from the same sources it builds from, so one look serves both.
 */
async function followedOf(request: ReadRequest, publish: boolean, runtime: CliRuntime): Promise<Followed> {
  if (!publish) {
    const read = await sourcesOf(request, runtime);
    return { sources: read.sources, inboxes: new Map(), published: undefined, scopeMoved: read.scopeMoved };
  }
  const published = await publishedSourcesOf(request, runtime);
  const sources = new Map(published.documents);
  let inboxMoved: ScopeMoved | undefined;
  if (request.session !== undefined) {
    const inbox = await sourcesOf({ ...request, documents: ['inbox'] }, runtime);
    inbox.sources.forEach((source, name) => sources.set(name, source));
    inboxMoved = inbox.scopeMoved;
  }
  const scopeMoved: ScopeMoved = async (files, onlyFolders) =>
    (await published.scopeMoved(files, onlyFolders)) || (inboxMoved === undefined ? false : await inboxMoved(files, onlyFolders));
  return { sources, inboxes: published.inboxes, published, scopeMoved };
}

/** What one look found. */
export interface Look {
  readonly revisions: DocumentRevision[];
  /** Each session's inbox revision, for a publisher's index; empty when the run publishes nothing. */
  readonly inbox: InboxRevision[];
  /** The version `<kit home>/current` names, undefined when none is. */
  readonly current: string | undefined;
}

/** Result of checking whether the scope's settings moved and reloading them when they did. */
export type ScopeSyncResult = 'current' | 'reloaded' | 'unreadable';

/**
 * When the follower looks at its files again (T5758). A look stamps each file every document reads, which over a
 * tree of teams is hundreds of files, so an idle follower looks only once a watched folder tells of a change, or
 * every second while any folder it reads cannot be watched, and in any case every {@link EVENTS_FALLBACK_MS}, for a
 * change the system did not tell of. The folders are those the last look reached, watched again whenever they differ.
 * `teamrig serve` runs the same looks for each followed team (docs/design/serve.md, Events).
 */
export class Looks<T extends FollowTarget = FollowTarget> {
  private readonly runtime: Pick<CliRuntime, 'folderSignals' | 'clock'>;
  private readonly reached: ReachedFolders;
  private target: T;
  private readonly current: CurrentVersionReader;
  private readonly reload: () => Promise<T>;
  private readonly onReload: ((next: T) => void) | undefined;
  private watch: FolderWatch | undefined;
  private folders: readonly string[] = [];
  private signalled = false;
  private lastLookAt = 0;
  private lastLook: Look | undefined;
  private passSync: ScopeSyncResult | undefined;
  private retryText: string | undefined;

  constructor(
    runtime: Pick<CliRuntime, 'folderSignals' | 'clock'>,
    reached: ReachedFolders,
    initial: T,
    kitHome: string,
    reload: () => Promise<T>,
    onReload?: (next: T) => void,
  ) {
    this.runtime = runtime;
    this.reached = reached;
    this.target = initial;
    this.current = new CurrentVersionReader(reached, kitHome);
    this.reload = reload;
    this.onReload = onReload;
  }

  /** Resets the per-pass sync cache so `sync()` checks `scopeMoved` at most once for the upcoming pass. */
  beginPass(): void {
    this.passSync = undefined;
  }

  /** Problem text when the last reload hit a mid-write unreadable config; undefined once current or reloaded. */
  retryProblem(): string | undefined {
    return this.retryText;
  }

  /** Whether a look is due now. */
  due(): boolean {
    const unwatched = this.watch === undefined || this.watch.unwatched().length > 0;
    return this.signalled || unwatched || this.runtime.clock.now() - this.lastLookAt >= EVENTS_FALLBACK_MS;
  }

  /** Whether any scope file (optionally under `onlyFolders`) moved since the current target was loaded; marks a look due when one did. */
  async scopeMoved(onlyFolders?: ReadonlySet<string>): Promise<boolean> {
    const moved = await this.target.scopeMoved(this.reached, onlyFolders);
    if (moved) {
      this.signalled = true;
    }
    return moved;
  }

  /**
   * Reloads the scope when any file or folder it read at start moved, reusing the pass's answer when called again in
   * the same pass. Returns `'current'` when nothing moved, `'reloaded'` once the new scope is active, or
   * `'unreadable'` when reloading hit an {@link UnreadableConfigError} (a config file halfway through a write),
   * keeping the last good scope and marking the next pass due to retry. All other errors propagate.
   */
  async sync(signalOnReload = false): Promise<ScopeSyncResult> {
    if (this.passSync !== undefined) {
      return this.passSync;
    }
    if (!(await this.target.scopeMoved(this.reached))) {
      this.retryText = undefined;
      this.passSync = 'current';
      return 'current';
    }
    try {
      const next = await this.reload();
      this.onReload?.(next);
      this.target = next;
      this.retryText = undefined;
      this.passSync = 'reloaded';
      if (signalOnReload) {
        this.signalled = true;
      }
      return 'reloaded';
    } catch (error) {
      if (error instanceof UnreadableConfigError) {
        this.signalled = true;
        this.retryText = RELOAD_RETRY_PROBLEM;
        this.passSync = 'unreadable';
        return 'unreadable';
      }
      throw error;
    }
  }

  /**
   * Every document's revision now and the version `<kit home>/current` names, watching the folders this look reached
   * when they differ from the last look's: the kit home's among them, so an install wakes the follower as a change does.
   */
  async look(): Promise<Look> {
    this.passSync = undefined;
    this.signalled = false;
    let unreadable = false;
    const { value, folders } = await this.reached.record(async () => {
      const synced = await this.sync();
      const current = await this.current.version();
      if (synced === 'unreadable' && this.lastLook !== undefined) {
        unreadable = true;
        // Keep the last good revisions while settings cannot be read: never hash a moved file over an older scope.
        return { ...this.lastLook, current };
      }
      return {
        revisions: await revisionsOf(this.target.sources),
        inbox: await inboxRevisionsOf(this.target.inboxes),
        current,
      };
    });
    this.lastLookAt = this.runtime.clock.now();
    this.lastLook = value;
    if (!unreadable && (this.watch === undefined || !sameFolders(folders, this.folders))) {
      this.watch?.close();
      this.folders = folders;
      this.watch = this.runtime.folderSignals.watch(folders, () => {
        this.signalled = true;
      });
      // A change after this look stamped its file but before its folder was watched would go untold: look once more.
      this.signalled = true;
    }
    return value;
  }

  close(): void {
    this.watch?.close();
    this.watch = undefined;
  }
}

function sameFolders(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((folder, index) => folder === other[index]);
}

/**
 * A follower's request from its arguments: `events`' own command line, or a query `teamrig serve` maps onto the same
 * flags, so both are held to the same checks.
 */
export function followRequestOf(args: ParsedArgs, env: Env): ReadRequest {
  const [extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}": events names its documents with --documents`);
  }
  if (!args.switches.has('json')) {
    throw new UsageError('events answers only as JSON in interface 1: add --json');
  }
  const documents = documentsOf(args.flags.get('documents'), args.flags.has('task'));
  return { documents, ...scopeFlagsOf(args, env), ...documentFlagsOf(args, documents), unless: new Map(), speaks: undefined };
}

/** The flags `--publish` refuses: it publishes one team-wide view of its own team, never one reader's. */
const PUBLISH_REFUSES = ['documents', 'team', 'owner', 'conversation', 'task', 'range'] as const;

/** A publisher's request: the published documents, the inbox too when `--session` names whose to follow. */
function publishRequestOf(args: ParsedArgs, runtime: CliRuntime): ReadRequest {
  const refused = PUBLISH_REFUSES.find((flag) => args.flags.has(flag));
  if (refused !== undefined) {
    throw new UsageError(`--publish publishes its own team's team-wide documents (${PUBLISHED_DOCUMENTS.join(', ')}): drop --${refused}`);
  }
  const request = followRequestOf(args, runtime.env);
  return { ...request, documents: request.session === undefined ? PUBLISHED_DOCUMENTS : [...PUBLISHED_DOCUMENTS, 'inbox'] };
}

/**
 * `--documents`: the documents to follow, each once. With the flag left out, every document of the interface, but
 * `history` only when `--task` names its task: `history` is one task's, so with no task it would refuse the whole run.
 */
function documentsOf(typed: string | undefined, taskNamed: boolean): readonly DocumentName[] {
  if (typed === undefined) {
    return taskNamed ? DOCUMENTS : DOCUMENTS.filter((name) => name !== 'history');
  }
  const documents: DocumentName[] = [];
  for (const name of typed.split(',')) {
    if (!isDocumentName(name)) {
      throw new UsageError(`${DOCUMENTS_FORM}; got "${name}"`);
    }
    if (documents.includes(name)) {
      throw new UsageError(`--documents names ${name} twice`);
    }
    documents.push(name);
  }
  return documents;
}

/**
 * Each followed document with its revision now. A document whose files could not be stamped (a permission refused,
 * a disk gone) is named with no revision, which differs from any it held: the reader then reads it and is told why.
 */
async function revisionsOf(sources: ReadonlyMap<DocumentName, DocumentSource>): Promise<DocumentRevision[]> {
  const revisions: DocumentRevision[] = [];
  for (const [document, source] of sources) {
    revisions.push({ document, revision: await revisionOrNull(source) });
  }
  return revisions;
}

/** Each session's inbox revision, by the same rule: a stamp refused names the inbox with no revision. */
async function inboxRevisionsOf(inboxes: ReadonlyMap<string, DocumentSource>): Promise<InboxRevision[]> {
  const revisions: InboxRevision[] = [];
  for (const [session, source] of inboxes) {
    revisions.push({ session, revision: await revisionOrNull(source) });
  }
  return revisions;
}

async function revisionOrNull(source: DocumentSource): Promise<string | null> {
  try {
    return revisionOf(await source.parts());
  } catch {
    return null;
  }
}
